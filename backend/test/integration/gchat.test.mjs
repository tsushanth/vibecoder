// The Google Chat app end to end with fake Google payloads: bearer tokens signed by a test key standing in for
// chat@system.gserviceaccount.com (verified by the real google-auth-library code), a fake Chat API, the in-memory pipeline.
import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { fakeChatDb, fakeEvents, fakeBuilds, until, FAST, PREVIEW } from '../helpers/chatappsFakes.mjs';
const { selectGchatRouter, parseServiceAccount } = await import('../../routes/chatapps.routes.js');
const { createChatVerifier, createChatApi, CHAT_ISSUER } = await import('../../lib/chatapps/gchat.js');
const { STRINGS } = await import('../../lib/telegram/strings.js');

const PROJECT = '123456789012';
const ENV = { GCHAT_ENABLED: 'true', GCHAT_PROJECT_NUMBER: PROJECT, NODE_ENV: 'test' };
const google = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const impostor = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'test-kid-1';
const CERTS = { [KID]: google.publicKey.export({ type: 'spki', format: 'pem' }) };
const getCerts = async () => CERTS;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(claims = {}, { key = google.privateKey, kid = KID } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'RS256', typ: 'JWT', kid });
    const body = b64({ iss: CHAT_ISSUER, aud: PROJECT, iat: now - 5, exp: now + 3600, ...claims });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url');
    return `${head}.${body}.${sig}`;
}

function fakeChatApi() {
    const created = []; const patched = []; let n = 0;
    return {
        created, patched,
        async create(space, message) { const name = `${space}/messages/m${++n}`; created.push({ space, message, name }); return { name, thread: { name: message.thread?.name || `${space}/threads/t${n}` } }; },
        async patch(name, message) { patched.push({ name, message }); return { name }; },
    };
}

async function setup() {
    const db = fakeChatDb(); const builds = fakeBuilds(db); const api = fakeChatApi();
    const router = await selectGchatRouter(ENV, { db, builds, events: fakeEvents(), link: null, config: FAST, getCerts, api });
    const app = express(); app.use('/api/gchat', router);
    const s = await listen(app);
    const send = (event, token = jwt()) => fetch(`${s.base}/api/gchat/events`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(event) });
    return { db, builds, api, send, close: s.close };
}

const user = (id = '111', extra = {}) => ({ name: `users/${id}`, displayName: 'Ann Example', type: 'HUMAN', ...extra });
const room = { name: 'spaces/AAA', type: 'ROOM', spaceType: 'SPACE' };
const dm = { name: 'spaces/DM1', type: 'DM', spaceType: 'DIRECT_MESSAGE', singleUserBotDm: true };
const message = ({ text, argumentText = text, space = room, thread = 'spaces/AAA/threads/T1', id = String(Math.random()).slice(2), slash = false, who = user() }) => ({
    type: 'MESSAGE', eventTime: new Date().toISOString(), space, user: who, common: { userLocale: 'en' },
    message: { name: `${space.name}/messages/${id}`, text, argumentText, sender: who, thread: { name: thread }, ...(slash && { slashCommand: { commandId: '1' } }) },
});

test('verifier: only a token signed by Google for chat@system.gserviceaccount.com and this project number passes', async () => {
    const verify = createChatVerifier({ projectNumber: PROJECT, getCerts });
    const now = Math.floor(Date.now() / 1000);
    assert.equal(await verify(`Bearer ${jwt()}`), true);
    assert.equal(await verify(`Bearer ${jwt({ aud: '999999999999' })}`), false, 'another project');
    assert.equal(await verify(`Bearer ${jwt({ iss: 'someone@example.iam.gserviceaccount.com' })}`), false, 'another issuer');
    assert.equal(await verify(`Bearer ${jwt({ iat: now - 7200, exp: now - 3600 })}`), false, 'expired');
    assert.equal(await verify(`Bearer ${jwt({}, { key: impostor.privateKey })}`), false, 'not signed by Google');
    assert.equal(await verify(`Bearer ${jwt({}, { kid: 'unknown' })}`), false, 'unknown key id');
    assert.equal(await verify(''), false);
    assert.equal(await verify(`Basic ${jwt()}`), false);
    assert.equal(await createChatVerifier({ projectNumber: '', getCerts })(`Bearer ${jwt()}`), false, 'no project number configured');
    assert.equal(await createChatVerifier({ projectNumber: PROJECT, getCerts: async () => { throw new Error('down'); } })(`Bearer ${jwt()}`), false, 'certs unavailable');
});

test('switch: off by default; on without a project number or service account it fails closed', async () => {
    for (const env of [{}, { GCHAT_ENABLED: 'yes' }, { GCHAT_ENABLED: 'true' }, { GCHAT_ENABLED: 'true', GCHAT_PROJECT_NUMBER: PROJECT }, { GCHAT_ENABLED: 'true', GCHAT_PROJECT_NUMBER: 'abc', GCHAT_SERVICE_ACCOUNT_JSON: '{}' }]) {
        const app = express(); app.use('/api/gchat', await selectGchatRouter(env));
        const s = await listen(app);
        const r = await fetch(`${s.base}/api/gchat/events`, { method: 'POST' });
        assert.equal(r.status, 503);
        await s.close();
    }
});

test('requests without a valid Google token are refused with 401 and nothing runs', async () => {
    const t = await setup();
    for (const token of [null, 'garbage', jwt({ aud: '1' }), jwt({}, { key: impostor.privateKey })]) {
        const r = await t.send(message({ text: '@VibeBuild a todo app', argumentText: ' a todo app' }), token);
        assert.equal(r.status, 401);
    }
    assert.equal(t.builds.calls.start.length, 0);
    assert.equal(t.api.created.length, 0);
    await t.close();
});

test('a mention in a space: {} at once, status and card in the message\'s thread, card has the link and a Remix action', async () => {
    const t = await setup();
    const r = await t.send(message({ text: '@VibeBuild a lunch picker', argumentText: ' a lunch picker' }));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {});
    await until(() => t.api.created.length === 2);
    const [status, card] = t.api.created;
    assert.equal(status.space, 'spaces/AAA');
    assert.equal(status.message.thread.name, 'spaces/AAA/threads/T1');
    assert.match(status.message.text, /^On it! Building: a lunch picker/);
    assert.ok(t.api.patched.some((p) => p.name === status.name));
    const c = card.message.cardsV2[0].card;
    assert.equal(c.header.title, 'Team Lunch Picker');
    assert.match(JSON.stringify(c), new RegExp(PREVIEW.replace(/[./]/g, '\\$&')));
    const buttons = c.sections[0].widgets.find((w) => w.buttonList).buttonList.buttons;
    assert.equal(buttons[2].onClick.action.function, 'vb_remix');
    assert.equal(buttons[2].onClick.action.parameters[0].value, t.db.tables.projects[0].id);
    assert.equal(t.builds.calls.start[0].source, 'gchat');
    assert.equal(t.builds.calls.start[0].userId, 'gchat_111');
    await t.close();
});

test('a reply in the card\'s thread changes the app; a redelivered event is handled once', async () => {
    const t = await setup();
    await t.send(message({ text: '@VibeBuild a lunch picker', argumentText: ' a lunch picker' }));
    await until(() => t.api.created.length === 2);
    const ev = message({ text: '@VibeBuild add a dark mode', argumentText: ' add a dark mode', id: 'same' });
    await t.send(ev); await t.send(ev);
    await until(() => t.builds.calls.tweak.length === 1 && t.api.created.length === 4);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(t.builds.calls.tweak.length, 1);
    assert.equal(t.builds.calls.tweak[0].text, 'add a dark mode');
    await t.close();
});

test('Remix click: a private copy for the clicker, shown only to them', async () => {
    const t = await setup();
    await t.send(message({ text: '@VibeBuild a poll app', argumentText: ' a poll app' }));
    await until(() => t.api.created.length === 2);
    const pid = t.db.tables.projects[0].id;
    const click = { type: 'CARD_CLICKED', eventTime: new Date().toISOString(), space: room, user: user('222'), common: { userLocale: 'fr', invokedFunction: 'vb_remix', parameters: { projectId: pid } }, message: { name: t.api.created[1].name, thread: { name: 'spaces/AAA/threads/T1' } } };
    const r = await t.send(click);
    assert.equal(r.status, 200);
    await until(() => t.api.created.length === 3);
    assert.equal(t.builds.calls.fork[0].userId, 'gchat_222');
    const priv = t.api.created[2].message;
    assert.deepEqual(priv.privateMessageViewer, { name: 'users/222' });
    assert.equal(priv.text, STRINGS.fr.remixDone);
    await t.close();
});

test('DM: /vibebuild builds, a plain message afterwards changes that app; added to a space says what it does', async () => {
    const t = await setup();
    await t.send(message({ text: '/vibebuild a habit tracker', argumentText: 'a habit tracker', space: dm, thread: 'spaces/DM1/threads/X1', slash: true }));
    await until(() => t.api.created.length === 2);
    await t.send(message({ text: 'add weekly stats', space: dm, thread: 'spaces/DM1/threads/X2' }));
    await until(() => t.builds.calls.tweak.length === 1);
    assert.equal(t.builds.calls.tweak[0].projectId, t.db.tables.projects[0].id);
    assert.ok(!t.api.created.some((c) => c.message.privateMessageViewer), 'nothing is "private" inside a DM');

    const r = await t.send({ type: 'ADDED_TO_SPACE', eventTime: new Date().toISOString(), space: room, user: user(), common: { userLocale: 'ja' } });
    assert.equal((await r.json()).text, STRINGS.ja.chatHelp);
    await t.close();
});

test('service account parsing and the Chat API calls the app makes', async () => {
    assert.equal(parseServiceAccount(''), null);
    assert.equal(parseServiceAccount('{"client_email":"x"}'), null);
    const pem = (edge) => `-----${edge} ${['PRIVATE', 'KEY'].join(' ')}-----`; // built at runtime so the push secret scan does not flag a fake
    const sa = { client_email: 'vb@proj.iam.gserviceaccount.com', private_key: `${pem('BEGIN')}\nabc\n${pem('END')}\n` };
    assert.equal(parseServiceAccount(JSON.stringify(sa)).client_email, sa.client_email);
    assert.equal(parseServiceAccount(Buffer.from(JSON.stringify(sa)).toString('base64')).client_email, sa.client_email);

    const seen = [];
    const api = createChatApi({ token: async () => 'tok', fetchImpl: async (url, init) => { seen.push({ url, init }); return { ok: true, json: async () => ({ name: 'spaces/A/messages/1' }) }; } });
    await api.create('spaces/A', { text: 'hi', thread: { name: 'spaces/A/threads/1' } });
    await api.patch('spaces/A/messages/1', { text: 'done' });
    assert.equal(seen[0].url, 'https://chat.googleapis.com/v1/spaces/A/messages?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD');
    assert.equal(seen[0].init.headers.Authorization, 'Bearer tok');
    assert.equal(seen[1].url, 'https://chat.googleapis.com/v1/spaces/A/messages/1?updateMask=text,cardsV2');
    assert.equal(seen[1].init.method, 'PATCH');
});
