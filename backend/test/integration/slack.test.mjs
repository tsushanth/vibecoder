// The Slack app end to end with fake Slack payloads: signed requests into the real Bolt receiver, a fake Slack Web API for the
// app's replies, and the in-memory build pipeline. No network, no Slack account.
import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { fakeChatDb, fakeEvents, fakeBuilds, until, FAST, PREVIEW } from '../helpers/chatappsFakes.mjs';
const { selectSlackRouter } = await import('../../routes/chatapps.routes.js');
const { STRINGS } = await import('../../lib/telegram/strings.js');
const { escapeSlack, stripMentions } = await import('../../lib/chatapps/slack.js');

const SIGNING = 'slack_signing_secret_for_tests_0123456789';
const BOT_TOKEN = ['xoxb', 'fake', 'for', 'tests'].join('-'); // built at runtime so the push secret scan does not flag a fake
const ENV = { SLACK_ENABLED: 'true', SLACK_SIGNING_SECRET: SIGNING, SLACK_BOT_TOKEN: BOT_TOKEN, NODE_ENV: 'test' };

/** A fake Slack Web API: records every call; chat.postMessage returns a new ts. */
async function fakeSlackApi({ locale = 'en-US', postError = null } = {}) {
    const calls = []; let ts = 1000;
    const app = express();
    app.use(express.urlencoded({ extended: true })); app.use(express.json());
    app.post('/api/:method', (req, res) => {
        const body = { ...req.body };
        for (const k of ['blocks']) if (typeof body[k] === 'string') { try { body[k] = JSON.parse(body[k]); } catch { /* keep */ } }
        calls.push({ method: req.params.method, body, auth: req.get('authorization') });
        switch (req.params.method) {
            case 'auth.test': return res.json({ ok: true, user_id: 'UBOT', bot_id: 'BBOT', team_id: 'T1' });
            case 'users.info': return res.json({ ok: true, user: { id: body.user, locale, real_name: 'Ann Example' } });
            case 'chat.postMessage': return postError ? res.json({ ok: false, error: postError }) : res.json({ ok: true, channel: body.channel, ts: `${++ts}.0001` });
            default: return res.json({ ok: true });
        }
    });
    const s = await listen(app);
    return { ...s, calls, of: (m) => calls.filter((c) => c.method === m) };
}

async function setup(opts = {}) {
    const api = await fakeSlackApi(opts);
    const db = fakeChatDb();
    const builds = fakeBuilds(db);
    const events = fakeEvents();
    const responses = [];
    const router = await selectSlackRouter(ENV, { db, builds, events, link: null, config: FAST, clientOptions: { slackApiUrl: `${api.base}/api/`, retryConfig: { retries: 0 } } });
    const app = express();
    app.post('/response-url', express.json(), (req, res) => { responses.push(req.body); res.json({ ok: true }); });
    app.use('/api/slack', router); // no body parser in front, as in server.js
    const s = await listen(app);
    return { api, db, builds, events, responses, base: s.base, close: async () => { await s.close(); await api.close(); } };
}

function sign(body, { secret = SIGNING, ts = Math.floor(Date.now() / 1000) } = {}) {
    const sig = `v0=${crypto.createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')}`;
    return { 'x-slack-signature': sig, 'x-slack-request-timestamp': String(ts) };
}
const postJson = (base, payload, opts) => { const body = JSON.stringify(payload); return fetch(`${base}/api/slack/events`, { method: 'POST', headers: { 'content-type': 'application/json', ...sign(body, opts) }, body }); };
const postForm = (base, fields, opts) => { const body = new URLSearchParams(fields).toString(); return fetch(`${base}/api/slack/events`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...sign(body, opts) }, body }); };
const eventBody = (event, id = `Ev${Math.random().toString(36).slice(2)}`) => ({ type: 'event_callback', team_id: 'T1', api_app_id: 'A1', event_id: id, event_time: Math.floor(Date.now() / 1000), event, authorizations: [{ team_id: 'T1', user_id: 'UBOT', is_bot: true }] });

test('switch: off by default, and on without secrets it fails closed', async () => {
    for (const env of [{}, { SLACK_ENABLED: '1' }, { SLACK_ENABLED: 'true' }, { SLACK_ENABLED: 'true', SLACK_SIGNING_SECRET: SIGNING, SLACK_BOT_TOKEN: 'not-a-bot-token' }]) {
        const app = express(); app.use('/api/slack', await selectSlackRouter(env));
        const s = await listen(app);
        const r = await fetch(`${s.base}/api/slack/events`, { method: 'POST', body: '{}' });
        assert.equal(r.status, 503);
        assert.equal((await r.json()).error, env.SLACK_ENABLED === 'true' ? 'not configured' : 'disabled');
        await s.close();
    }
});

test('signature: missing, wrong, other secret and stale timestamps are refused with 401; nothing is called', async () => {
    const t = await setup();
    const body = JSON.stringify({ type: 'url_verification', challenge: 'abc' });
    const tries = [
        {},
        { 'x-slack-signature': 'v0=deadbeef', 'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000)) },
        sign(body, { secret: 'another_secret_entirely_0123456789' }),
        sign(body, { ts: Math.floor(Date.now() / 1000) - 600 }),
    ];
    for (const h of tries) {
        const r = await fetch(`${t.base}/api/slack/events`, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body });
        assert.equal(r.status, 401);
    }
    // a signed body that was changed in transit
    const h = sign(body);
    const r = await fetch(`${t.base}/api/slack/events`, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: body.replace('abc', 'xyz') });
    assert.equal(r.status, 401);
    assert.equal(t.api.calls.length, 0);
    // the URL check Slack makes when the events URL is saved
    const ok = await postJson(t.base, { type: 'url_verification', challenge: 'abc' });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).challenge, 'abc');
    await t.close();
});

test('/vibebuild <idea>: acked at once, status in the channel, card in its thread (also sent to the channel) with Remix', async () => {
    const t = await setup();
    const r = await postForm(t.base, { command: '/vibebuild', text: 'a lunch picker for the team', team_id: 'T1', user_id: 'U1', user_name: 'ann', channel_id: 'C1', channel_name: 'general', response_url: `${t.base}/response-url`, trigger_id: 'x' });
    assert.equal(r.status, 200);
    // the thread is mapped just after the card is posted (lib/chatapps/core.js deliver), so wait for both
    await until(() => t.api.of('chat.postMessage').some((c) => c.body.thread_ts) && t.db.tables.chat_app_threads?.length);
    const [status, card] = t.api.of('chat.postMessage');
    assert.equal(status.body.channel, 'C1');
    assert.equal(status.auth, `Bearer ${BOT_TOKEN}`);
    assert.match(status.body.text, /^On it! Building: a lunch picker/);
    assert.equal(card.body.thread_ts, '1001.0001');
    assert.equal(String(card.body.reply_broadcast), 'true');
    const blocks = card.body.blocks;
    assert.match(JSON.stringify(blocks), new RegExp(PREVIEW.replace(/[./]/g, '\\$&')));
    const buttons = blocks.find((b) => b.type === 'actions').elements;
    assert.deepEqual(buttons.map((b) => b.action_id), ['vb_open_0', 'vb_open_1', 'vb_remix']);
    assert.equal(buttons[2].value, t.db.tables.projects[0].id);
    assert.equal(t.builds.calls.start[0].source, 'slack');
    assert.equal(t.db.tables.chat_app_threads[0].thread_key, 'T1:C1:1001.0001');
    await t.close();
});

test('@mention: built in the mention\'s thread; a later mention in that thread changes the app; another person is told to Remix', async () => {
    const t = await setup();
    await postJson(t.base, eventBody({ type: 'app_mention', user: 'U1', text: '<@UBOT> a standup timer', ts: '500.1', channel: 'C2', team: 'T1' }));
    await until(() => t.api.of('chat.postMessage').length === 2);
    assert.ok(t.api.of('chat.postMessage').every((c) => c.body.thread_ts === '500.1'));
    assert.equal(t.builds.calls.start[0].prompt, 'a standup timer');

    await postJson(t.base, eventBody({ type: 'app_mention', user: 'U1', text: '<@UBOT> make the timer red', ts: '501.1', thread_ts: '500.1', channel: 'C2', team: 'T1' }));
    await until(() => t.builds.calls.tweak.length === 1 && t.api.of('chat.postMessage').length === 4);
    assert.equal(t.builds.calls.tweak[0].text, 'make the timer red');
    assert.equal(t.builds.calls.start.length, 1);

    await postJson(t.base, eventBody({ type: 'app_mention', user: 'U9', text: '<@UBOT> make it green', ts: '502.1', thread_ts: '500.1', channel: 'C2', team: 'T1' }));
    await until(() => t.api.of('chat.postEphemeral').length === 1);
    assert.equal(t.api.of('chat.postEphemeral')[0].body.user, 'U9');
    assert.equal(t.api.of('chat.postEphemeral')[0].body.text, escapeSlack(STRINGS.en.tweakNotOwner));
    assert.equal(t.builds.calls.tweak.length, 1);
    await t.close();
});

test('Remix button: acked, a private copy for the person who tapped, shown only to them', async () => {
    const t = await setup();
    await postJson(t.base, eventBody({ type: 'app_mention', user: 'U1', text: '<@UBOT> a poll app', ts: '600.1', channel: 'C3', team: 'T1' }));
    await until(() => t.api.of('chat.postMessage').length === 2);
    const pid = t.db.tables.projects[0].id;
    const payload = { type: 'block_actions', team: { id: 'T1' }, user: { id: 'U2', name: 'bob', team_id: 'T1' }, channel: { id: 'C3' }, container: { type: 'message', channel_id: 'C3' }, message: { ts: '601.1', thread_ts: '600.1' }, actions: [{ type: 'button', action_id: 'vb_remix', value: pid, action_ts: '1' }], trigger_id: 't', response_url: `${t.base}/response-url`, api_app_id: 'A1', token: 'x' };
    const r = await postForm(t.base, { payload: JSON.stringify(payload) });
    assert.equal(r.status, 200);
    await until(() => t.api.of('chat.postEphemeral').length === 1);
    assert.equal(t.builds.calls.fork[0].userId, 'slack_T1_U2');
    const eph = t.api.of('chat.postEphemeral')[0].body;
    assert.equal(eph.user, 'U2');
    assert.equal(eph.text, escapeSlack(STRINGS.en.remixDone));
    await t.close();
});

test('DMs: the reply goes in a thread, the user\'s Slack language is used, bot messages and retries are ignored', async () => {
    const t = await setup({ locale: 'es-ES' });
    const ev = eventBody({ type: 'message', channel_type: 'im', user: 'U1', text: 'una app de recetas', ts: '700.1', channel: 'D1', team: 'T1' }, 'EvSame');
    await postJson(t.base, ev);
    await postJson(t.base, ev); // Slack retry of the same event
    await postJson(t.base, eventBody({ type: 'message', channel_type: 'im', bot_id: 'BBOT', text: 'echo', ts: '700.2', channel: 'D1' }));
    await postJson(t.base, eventBody({ type: 'message', channel_type: 'channel', user: 'U1', text: 'not for the bot', ts: '700.3', channel: 'C1' }));
    await until(() => t.api.of('chat.postMessage').length === 2);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(t.builds.calls.start.length, 1);
    const status = t.api.of('chat.postMessage')[0].body;
    assert.equal(status.thread_ts, '700.1');
    assert.match(status.text, /^¡/);
    assert.equal(t.builds.calls.start[0].lang, 'es');
    await t.close();
});

test('slash command where the app cannot post: the person is told privately to invite it', async () => {
    const t = await setup({ postError: 'not_in_channel' });
    await postForm(t.base, { command: '/vibebuild', text: 'a lunch picker for the team', team_id: 'T1', user_id: 'U1', user_name: 'ann', channel_id: 'C7', channel_name: 'private-room', response_url: `${t.base}/response-url`, trigger_id: 'x' });
    await until(() => t.responses.length === 1);
    assert.equal(t.responses[0].response_type, 'ephemeral');
    assert.equal(t.responses[0].text, escapeSlack(STRINGS.en.needInvite));
    assert.equal(t.builds.calls.start.length, 0);
    await t.close();
});

test('helpers: mentions stripped, Slack escaping', () => {
    assert.equal(stripMentions('<@UBOT>  build <@U2|bob> a game '), 'build a game');
    assert.equal(escapeSlack('a <b> & c'), 'a &lt;b&gt; &amp; c');
});
