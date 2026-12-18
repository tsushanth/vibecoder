import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { fakeApi, fakeDb, fakeEvents, msg, cb } from '../helpers/telegramFakes.mjs';
const { createBot } = await import('../../lib/telegram/bot.js');
const { createLinkService } = await import('../../lib/telegramLink.js');
const { createTelegramRouter, defaultBotFactory } = await import('../../routes/telegram.routes.js');
const { STRINGS } = await import('../../lib/telegram/strings.js');

const PREVIEW = 'https://prev-abc12345.vibebuild.cc';
const IDEAS = [{ label: 'Todo', prompt: 'Build a todo app' }, { label: 'Quiz', prompt: 'Build a quiz game' }, { label: 'Blog', prompt: 'Build a blog' }];

/** A bot wired to fakes. `script` is the sequence of progress payloads the pipeline reports for a build. */
function setup({ hold = false, script = [{ status: 'building', phase: 'generate', percent: 10 }, { status: 'building', phase: 'verify', percent: 80 }, { status: 'ready' }], start, config = {}, db = fakeDb(), suggestions = IDEAS, more = {} } = {}) {
    let clock = 1_000_000;
    const api = fakeApi(); const events = fakeEvents(); const started = [];
    let i = 0; const waiters = [];
    const builds = {
        start: start || (async (args) => { started.push(args); db.tables.projects.push({ id: `p${started.length}`, creator_id: args.userId, title: 'Todo Pro', status: 'building', preview_url: null }); return { ok: true, projectId: `p${started.length}` }; }),
        progress: async () => script[Math.min(i++, script.length - 1)],
    };
    if (start) builds.start = async (a) => { started.push(a); return start(a); };
    Object.assign(builds, more);
    const link = createLinkService({ supabase: db, now: () => clock });
    const bot = createBot({
        api, db, link, builds, suggestions: { fetch: async () => suggestions }, events,
        config: { pollMs: 1000, editMinMs: 0, previewWaitMs: 5000, ...config },
        now: () => clock,
        sleep: async (ms) => { if (hold) { await new Promise((r) => waiters.push(r)); } clock += ms; const p = db.tables.projects.find((x) => x.status === 'building' && i >= script.length - 1); if (p && script.at(-1).status === 'ready') { p.status = 'ready'; p.preview_url = PREVIEW; } },
        log: { warn() {} },
    });
    return { bot, api, db, events, started, link, release: () => waiters.splice(0).forEach((r) => r()), tick: (ms) => { clock += ms; }, clock: () => clock };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

// ---------------------------------------------------------------- webhook route
test('webhook fails closed: 503 without a bot or without a secret', async () => {
    for (const extra of [{ botFactory: null, webhookSecret: 'x'.repeat(20) }, { botFactory: () => ({ handleUpdate() {} }), webhookSecret: '' }]) {
        const app = express(); app.use(express.json()); app.use('/t', createTelegramRouter({ workerSecret: 'w', ...extra }));
        const s = await listen(app);
        const r = await fetch(`${s.base}/t/webhook/anything`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        assert.equal(r.status, 503); await s.close();
    }
});

test('defaultBotFactory needs BOTH a token and a 16+ character secret', () => {
    assert.equal(defaultBotFactory({}), null);
    assert.equal(defaultBotFactory({ TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJ' }), null);
    assert.equal(defaultBotFactory({ TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJ', TELEGRAM_WEBHOOK_SECRET: 'short' }), null);
    assert.equal(typeof defaultBotFactory({ TELEGRAM_BOT_TOKEN: '123456:ABCDEFGHIJ', TELEGRAM_WEBHOOK_SECRET: 'x'.repeat(20), NODE_ENV: 'test' }), 'function');
});

test('webhook auth: path secret AND header must match; the work is done after the 200', async () => {
    const SECRET = 'whsec_0123456789abcdef';
    const got = [];
    // the handler waits for a gate the test opens only after the 200 arrived: no wall-clock budget to miss under load
    let open; const gate = new Promise((r) => { open = r; });
    const app = express(); app.use(express.json());
    app.use('/t', createTelegramRouter({ workerSecret: 'w', webhookSecret: SECRET, botFactory: () => ({ handleUpdate: async (u) => { await gate; got.push(u); } }) }));
    const s = await listen(app);
    const post = (path, headers = {}) => fetch(`${s.base}/t/webhook/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ update_id: 1 }), signal: AbortSignal.timeout(5000) }); // a router that waited for the handler would time out here
    assert.equal((await post(SECRET)).status, 401, 'no header');
    assert.equal((await post(SECRET, { 'x-telegram-bot-api-secret-token': 'wrong' })).status, 401, 'wrong header');
    assert.equal((await post('wrong', { 'x-telegram-bot-api-secret-token': SECRET })).status, 401, 'wrong path');
    assert.equal((await post(SECRET + 'x', { 'x-telegram-bot-api-secret-token': SECRET })).status, 401, 'longer path');
    assert.deepEqual(got, []);
    const ok = await post(SECRET, { 'x-telegram-bot-api-secret-token': SECRET });
    assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { ok: true });
    assert.deepEqual(got, [], 'replied before the handler finished');
    open(); for (let i = 0; i < 100 && !got.length; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(got, [{ update_id: 1 }]);
    await s.close();
});

// ---------------------------------------------------------------- dedupe, language
test('a redelivered update_id is handled once (memory and database)', async () => {
    const t = setup(); const u = msg('/help');
    await t.bot.handleUpdate(u); await t.bot.handleUpdate(u);
    assert.equal(t.api.sent().length, 1);
    // another process, same database: the unique update_id row catches it
    const t2 = setup({ db: t.db }); assert.deepEqual(await t2.bot.handleUpdate(u), { handled: false, reason: 'duplicate' });
    assert.equal(t2.api.sent().length, 0);
});

test('language comes from Telegram language_code, falls back to English, and /language overrides and persists', async () => {
    const t = setup();
    await t.bot.handleUpdate(msg('/help', { id: 1, lang: 'pt-BR' }));
    assert.match(t.api.last().text, /seus apps/);
    await t.bot.handleUpdate(msg('/help', { id: 2, lang: 'xx' }));
    assert.match(t.api.last().text, /your apps/);
    await t.bot.handleUpdate(msg('/help', { id: 3, lang: 'zh-hans' }));
    assert.match(t.api.last().text, /你的应用/);
    await t.bot.handleUpdate(msg('/help', { id: 4, lang: 'zh-hant' }));
    assert.match(t.api.last().text, /你的應用/);
    assert.equal(t.db.tables.telegram_chats.get('4').language, 'zh-TW');
    await t.bot.handleUpdate(msg('/help', { id: 5, lang: 'zh-HK' }));
    assert.equal(t.db.tables.telegram_chats.get('5').language, 'zh-HK');
    await t.bot.handleUpdate(msg('/help', { id: 6, lang: 'zh-TW' }));
    assert.equal(t.db.tables.telegram_chats.get('6').language, 'zh-TW');
    await t.bot.handleUpdate(msg('/language', { id: 1, lang: 'pt-BR' }));
    const kb = t.api.last().extra.reply_markup.inline_keyboard.flat();
    assert.equal(kb.length, 29); assert.ok(kb.some((b) => b.callback_data === 'l:zh-TW' && b.text === '繁體中文（台灣）') && kb.some((b) => b.callback_data === 'l:zh-HK' && b.text === '繁體中文（香港）') && kb.some((b) => b.callback_data === 'l:zh' && b.text === '简体中文')); assert.ok(kb.some((b) => b.callback_data === 'l:ja' && b.text === '日本語'));
    await t.bot.handleUpdate(cb('l:ja', { id: 1, lang: 'pt-BR' }));
    assert.equal(t.db.tables.telegram_chats.get('1').language, 'ja'); assert.equal(t.db.tables.telegram_chats.get('1').language_chosen, true);
    assert.equal(t.api.edits().at(-1).text, STRINGS.ja.langSet);
    await t.bot.handleUpdate(msg('/help', { id: 1, lang: 'pt-BR' }));
    assert.match(t.api.last().text, /アプリ/, 'the chosen language wins over language_code from now on');
    assert.ok(t.events.names().includes('language_changed'));
    await t.bot.handleUpdate(cb('l:zz', { id: 1 })); // not a language: ignored
    assert.equal(t.db.tables.telegram_chats.get('1').language, 'ja');
    await t.bot.handleUpdate(cb('l:zz-XX', { id: 1 })); // looks like a region tag but is not shipped: ignored
    assert.equal(t.db.tables.telegram_chats.get('1').language, 'ja');
    await t.bot.handleUpdate(cb('l:zh-HK', { id: 1 }));
    assert.equal(t.db.tables.telegram_chats.get('1').language, 'zh-HK');
});

test('/start greets in the language, offers localized idea buttons, and a tap builds that idea', async () => {
    const t = setup();
    await t.bot.handleUpdate(msg('/start app', { lang: 'de', first: 'Ann' }));
    const m = t.api.last();
    assert.match(m.text, /Hallo Ann/);
    const kb = m.extra.reply_markup.inline_keyboard;
    assert.deepEqual(kb.map((r) => r[0].text), ['Todo', 'Quiz', 'Blog']);
    assert.ok(t.events.list.some((e) => e.event === 'start' && e.props.start_payload === 'app' && e.props.new_chat === true));
    assert.equal(t.db.tables.telegram_chats.get('42').start_payload, 'app');
    await t.bot.handleUpdate(cb('i:1', { lang: 'de' })); await settle();
    assert.equal(t.started[0].prompt, 'Build a quiz game');
    assert.ok(t.events.names().includes('idea_picked'));
});

test('a tap on an idea after the offer expired says so', async () => {
    const t = setup(); await t.bot.handleUpdate(cb('i:0'));
    assert.equal(t.api.last().text, STRINGS.en.ideasExpired);
});

// ---------------------------------------------------------------- build flow
test('happy path: confirm, localized phase progress edits, then the preview link in a new message; events recorded', async () => {
    const t = setup();
    await t.bot.handleUpdate(msg('a habit tracker with <b>streaks</b> & charts', { lang: 'es' }));
    await settle();
    const confirm = t.api.sent()[0];
    assert.match(confirm.text, /Creando: a habit tracker with &lt;b&gt;streaks&lt;\/b&gt; &amp; charts/, 'user text is HTML-escaped');
    assert.equal(t.started[0].userId, 'tg_42'); assert.equal(t.started[0].prompt, 'a habit tracker with <b>streaks</b> & charts');
    assert.ok(t.db.tables.users.some((u) => u.user_id === 'tg_42' && !u.telegram_id), 'the anonymous identity has a users row (projects.creator_id references it) and no telegram_id');
    const progress = t.api.edits().map((e) => e.text);
    assert.ok(progress.some((x) => x.includes('Generar') && x.includes('10%')), 'Spanish phase names from the app strings');
    assert.ok(progress.some((x) => x.includes('Verificar') && x.includes('80%')));
    const done = t.api.last();
    assert.match(done.text, /Tu app está lista/); assert.ok(done.text.includes(PREVIEW));
    const urls = done.extra.reply_markup.inline_keyboard.flat().map((b) => b.url);
    assert.deepEqual(urls, [PREVIEW, 'https://vibebuild.cc/project/p1']);
    assert.deepEqual(t.events.names().filter((n) => n.startsWith('build')), ['build_queued', 'build_finished']);
    const q = t.events.list.find((e) => e.event === 'build_queued'); assert.equal(q.language, 'es'); assert.equal(q.channel, 'telegram'); assert.equal(q.projectId, 'p1');
    assert.equal(t.db.tables.telegram_chats.get('42').active_project_id, null, 'the followed build is cleared');
    assert.equal(JSON.stringify(t.events.list).includes('habit'), false, 'no prompt text in events');
});

test('progress edits show this app\'s own line under the steps (HTML-escaped), and only the steps when there is none', async () => {
    const line = 'Montando el menú <y> el pedido por WhatsApp…';
    const t = setup({ script: [{ status: 'building', phase: 'generate', stage: 'generating', percent: 10, stageText: line }, { status: 'building', phase: 'validate', stage: 'checking', percent: 60 }, { status: 'ready' }] });
    await t.bot.handleUpdate(msg('una tienda con pedidos por WhatsApp', { lang: 'es' }));
    await settle();
    const progress = t.api.edits().map((e) => e.text);
    const first = progress.find((x) => x.includes('10%'));
    assert.ok(first.includes('Generar'), 'the localized steps stay');
    assert.ok(first.includes('<i>Montando el menú &lt;y&gt; el pedido por WhatsApp…</i>'), first);
    const second = progress.find((x) => x.includes('60%'));
    assert.ok(second && !second.includes('<i>'), 'a stage without a line shows only the steps');
});

test('failure path: a failed build edits the status message and records build_failed', async () => {
    const t = setup({ script: [{ status: 'building', phase: 'generate', percent: 5 }, { status: 'failed' }] });
    await t.bot.handleUpdate(msg('an app', { lang: 'fr' })); await settle();
    assert.equal(t.api.edits().at(-1).text, STRINGS.fr.failed);
    assert.ok(t.events.names().includes('build_failed')); assert.ok(!t.events.names().includes('build_finished'));
    await t.bot.handleUpdate(msg('another app', { lang: 'fr' })); await settle();
    assert.equal(t.started.length, 2, 'the chat is free to build again after a failure');
});

test('pipeline refusals map to messages: 429 limit, busy workers, rejected prompt, dispatch error', async () => {
    for (const [r, key, code] of [[{ ok: false, status: 429 }, 'limit', 'LIMIT'], [{ ok: false, status: 429, systemBusy: true }, 'capacity', 'BUSY'], [{ ok: false, status: 400 }, 'rejected', 'REJECTED'], [{ ok: false, status: 502 }, 'failed', 'DISPATCH']]) {
        const t = setup({ start: async () => r });
        await t.bot.handleUpdate(msg('make me an app')); await settle();
        assert.equal(t.api.edits().at(-1).text, STRINGS.en[key], key);
        assert.equal(t.events.list.find((e) => e.event === 'build_failed').props.error_code, code);
        assert.equal(t.bot._state().active, 0, 'no stuck slot');
    }
});

test('one build at a time per chat; /stop stops following it', async () => {
    const t = setup({ hold: true, script: [{ status: 'building', phase: 'generate', percent: 5 }] });
    t.bot.handleUpdate(msg('first app')); await settle();
    await t.bot.handleUpdate(msg('second app'));
    assert.equal(t.api.last().text, STRINGS.en.busy); assert.equal(t.started.length, 1);
    await t.bot.handleUpdate(msg('/stop'));
    assert.equal(t.api.edits().at(-1).text, STRINGS.en.stopped);
    assert.ok(t.events.names().includes('build_stopped'));
    await t.bot.handleUpdate(msg('/stop'));
    assert.equal(t.api.last().text, STRINGS.en.nothingToStop);
});

test('limits: unlinked chats get a daily cap (then a link nudge), hourly cap, global active cap, flood control', async () => {
    const t = setup({ config: { anonBuildsPerDay: 2 } });
    for (let n = 0; n < 2; n++) { await t.bot.handleUpdate(msg(`app number ${n}`)); await settle(); }
    await t.bot.handleUpdate(msg('app number 3')); assert.equal(t.api.last().text, STRINGS.en.anonCap);
    assert.equal(t.events.list.find((e) => e.props?.cap === 'anon_daily').event, 'rate_limited');
    assert.equal(t.started.length, 2);

    const h = setup({ config: { chatBuildsPerHour: 1 } });
    await h.bot.handleUpdate(msg('one')); await settle(); await h.bot.handleUpdate(msg('two'));
    assert.equal(h.api.last().text, STRINGS.en.limit);

    const g = setup({ hold: true, script: [{ status: 'building', phase: 'generate', percent: 5 }], config: { maxActiveBuilds: 1 } });
    g.bot.handleUpdate(msg('a', { id: 1 })); await settle();
    await g.bot.handleUpdate(msg('b', { id: 2 }));
    assert.equal(g.api.last().text, STRINGS.en.capacity);

    const f = setup({ config: { msgPerMin: 3 } });
    for (let n = 0; n < 3; n++) await f.bot.handleUpdate(msg('/help'));
    await f.bot.handleUpdate(msg('/help')); assert.equal(f.api.last().text, STRINGS.en.slow);
    const before = f.api.sent().length; await f.bot.handleUpdate(msg('/help')); assert.equal(f.api.sent().length, before, 'only one notice per minute');
});

test('a linked chat builds as its VibeBuild account and is not subject to the unlinked cap', async () => {
    const db = fakeDb({ users: [{ user_id: 'real-1', display_name: 'Ann', telegram_id: '42' }] });
    const t = setup({ db, config: { anonBuildsPerDay: 0 } });
    await t.bot.handleUpdate(msg('an app')); await settle();
    assert.equal(t.started[0].userId, 'real-1');
});

test('the build stays inside the prompt rules: very long text is refused locally, empty/non-text gets a hint', async () => {
    const t = setup();
    await t.bot.handleUpdate(msg('x'.repeat(2001))); assert.equal(t.api.last().text, STRINGS.en.tooLong);
    await t.bot.handleUpdate({ update_id: 5001, message: { message_id: 1, from: { id: 42, is_bot: false, first_name: 'A' }, chat: { id: 42, type: 'private' }, photo: [{}] } });
    assert.equal(t.api.last().text, STRINGS.en.textOnly);
    assert.equal(t.started.length, 0);
});

test('groups get a private-chat hint, commands for another bot are ignored, bots and unknown update kinds are ignored', async () => {
    const t = setup();
    await t.bot.handleUpdate(msg('hello', { type: 'group' })); assert.equal(t.api.last().text, STRINGS.en.privateOnly);
    const n = t.api.sent().length;
    await t.bot.handleUpdate(msg('/start@some_other_bot')); assert.equal(t.api.sent().length, n);
    assert.deepEqual(await t.bot.handleUpdate({ update_id: 9001, edited_message: {} }), { handled: false, reason: 'ignored' });
    assert.deepEqual(await t.bot.handleUpdate({ update_id: 'x' }), { handled: false, reason: 'invalid' });
});

test('/apps lists the chat\'s projects (escaped) and says so when there are none', async () => {
    const db = fakeDb({ projects: [{ id: 'a', creator_id: 'tg_42', title: 'My <app>', status: 'ready', preview_url: PREVIEW }, { id: 'b', creator_id: 'tg_42', title: 'Broken', status: 'failed', preview_url: null }] });
    const t = setup({ db });
    await t.bot.handleUpdate(msg('/apps'));
    const text = t.api.last().text;
    assert.match(text, /My &lt;app&gt;/); assert.ok(text.includes(`href="${PREVIEW}"`)); assert.ok(text.includes('❌'));
    const e = setup(); await e.bot.handleUpdate(msg('/apps')); assert.equal(e.api.last().text, STRINGS.en.appsEmpty);
});

// ---------------------------------------------------------------- linking
test('link flow: deep link /start link_CODE attaches the chat to the account and moves earlier anonymous builds', async () => {
    const db = fakeDb({ users: [{ user_id: 'real-1', display_name: 'Ann Real', telegram_id: null }], projects: [{ id: 'old', creator_id: 'tg_42', title: 'Old', status: 'ready' }] });
    const t = setup({ db });
    await t.bot.handleUpdate(msg('/link'));
    const btn = t.api.last().extra.reply_markup.inline_keyboard[0][0];
    assert.equal(btn.url, 'https://vibebuild.cc/connect?tg_id=42&src=tg');
    const m = t.link.mint('real-1', '1.1.1.1'); assert.ok(m.ok);
    await t.bot.handleUpdate(msg(`/start link_${m.code}`));
    assert.match(t.api.last().text, /Connected! Welcome, Ann Real/);
    assert.equal(db.tables.users.find((u) => u.user_id === 'real-1').telegram_id, '42');
    assert.equal(db.tables.projects[0].creator_id, 'real-1');
    assert.ok(t.events.names().includes('link_done'));
    assert.equal((await t.link.consume({ code: m.code, key: 'k', telegramId: 1 })).status, 404, 'single use');
    await t.bot.handleUpdate(msg('/link')); assert.match(t.api.last().text, /already connected: Ann Real/);
});

test('link flow: a pasted 6-character code works, a bad code is refused, repeated bad codes are limited', async () => {
    const db = fakeDb({ users: [{ user_id: 'real-1', display_name: 'Ann' }] });
    const t = setup({ db });
    const m = t.link.mint('real-1', '2.2.2.2');
    await t.bot.handleUpdate(msg(m.code.toLowerCase())); assert.match(t.api.last().text, /Connected!/);
    await t.bot.handleUpdate(msg('ABCDEF')); assert.equal(t.api.last().text, STRINGS.en.linkBad);
    assert.ok(t.events.names().includes('link_failed'));
    const lim = setup({ config: { msgPerMin: 100 } });
    for (let n = 0; n < 10; n++) await lim.bot.handleUpdate(msg('ABCDE' + n));
    await lim.bot.handleUpdate(msg('ABCDEF')); assert.equal(lim.api.last().text, STRINGS.en.slow, 'per-chat failure limit');
});

// ---------------------------------------------------------------- restart
test('after a restart, resumeActive() follows the build again and still delivers the link', async () => {
    const db = fakeDb({ projects: [{ id: 'p9', creator_id: 'tg_42', title: 'Resumed', status: 'building', preview_url: null }] });
    const t0 = setup({ db });
    db.tables.telegram_chats.set('42', { telegram_id: '42', language: 'it', anon_user_id: 'tg_42', active_project_id: 'p9', active_message_id: 55, active_started_at: new Date(t0.clock()).toISOString() });
    const t = setup({ db, script: [{ status: 'building', phase: 'fix', percent: 50 }, { status: 'ready' }] });
    assert.equal(await t.bot.resumeActive(), 1); await settle();
    assert.equal(t.api.last().chatId, '42'); assert.match(t.api.last().text, /La tua app è pronta/);
});

// ---------------------------------------------------------------- metrics coverage
test('start payloads from the website keep their own bucket (web_home, web_connect), not "other"', async () => {
    const t = setup();
    for (const [id, payload] of [[1, 'web_home'], [2, 'web_connect'], [3, 'web'], [4, 'app_settings'], [5, 'whatever']]) await t.bot.handleUpdate(msg(`/start ${payload}`, { id }));
    assert.deepEqual(t.events.list.filter((e) => e.event === 'start').map((e) => e.props.start_payload), ['web_home', 'web_connect', 'web', 'app_settings', 'other']);
});

test('blocking and unblocking the bot are recorded (private chats only, no chat row created)', async () => {
    const t = setup(); await t.bot.handleUpdate(msg('/start', { id: 7, lang: 'de' }));
    let n = 9000; const mcm = (id, type, oldStatus, newStatus) => ({ update_id: ++n, my_chat_member: { chat: { id, type }, from: { id }, old_chat_member: { status: oldStatus }, new_chat_member: { status: newStatus } } });
    assert.deepEqual(await t.bot.handleUpdate(mcm(7, 'private', 'member', 'kicked')), { handled: true });
    await t.bot.handleUpdate(mcm(7, 'private', 'kicked', 'member'));
    await t.bot.handleUpdate(mcm(8, 'private', 'member', 'kicked'));
    await t.bot.handleUpdate(mcm(9, 'group', 'member', 'kicked'));
    await t.bot.handleUpdate(mcm(10, 'private', 'member', 'member'));
    const got = t.events.list.filter((e) => e.event === 'bot_blocked' || e.event === 'bot_unblocked');
    assert.deepEqual(got.map((e) => [e.event, e.chatId, e.language ?? null]), [['bot_blocked', 7, 'de'], ['bot_unblocked', 7, 'de'], ['bot_blocked', 8, null]]);
    assert.equal(t.db.tables.telegram_chats.has('8'), false);
});

test('a handler error is recorded as bot_error with a code only', async () => {
    const t = setup();
    const u = msg('hello', { id: 11 }); Object.defineProperty(u.message, 'text', { get() { throw new Error('boom with secret text'); } });
    assert.deepEqual(await t.bot.handleUpdate(u), { handled: false, reason: 'error' });
    const e = t.events.list.find((x) => x.event === 'bot_error');
    assert.ok(e); assert.deepEqual(e.props, { error_code: 'HANDLER' }); assert.equal(JSON.stringify(e).includes('secret'), false);
});

// ---------------------------------------------------------------- messages that are not an app description
test('a bare management word, greeting or emoji is answered with help, never built', async () => {
    for (const [text, lang] of [['삭제', 'ko'], [' 삭제! ', 'ko'], ['지워 줘', 'ko'], ['Ok', 'en'], ['can you talk', 'en'], ['Delete.', 'en'], ['Olá', 'pt-BR'], ['删除', 'zh-hans'], ['👍', 'en'], ['❤️', 'en'], ['??', 'en']]) {
        const t = setup();
        await t.bot.handleUpdate(msg(text, { lang })); await settle();
        assert.equal(t.started.length, 0, `${text} must not start a build`);
        assert.equal(t.api.sent().length, 1);
        assert.match(t.api.last().text, /\/apps/, 'the help text lists the commands');
        const ev = t.events.list.find((e) => e.event === 'help');
        assert.equal(ev.props.command, 'text');
        assert.ok(!t.events.names().some((n) => n.startsWith('build')));
    }
    const ko = setup(); await ko.bot.handleUpdate(msg('삭제', { lang: 'ko' }));
    assert.equal(ko.api.last().text, STRINGS.ko.help);
});

test('short and look-alike descriptions still build', async () => {
    for (const text of ['계산기', '메모 삭제 기능이 있는 할일 앱', '삭제 도구', 'calculator', '2048', 'snake', 'a hello world page', 'delete duplicate lines tool', 'stopwatch', '仕事']) {
        const t = setup();
        await t.bot.handleUpdate(msg(text)); await settle();
        assert.equal(t.started.length, 1, `${text} must build`);
        assert.equal(t.started[0].prompt, text);
    }
});

// ---------------------------------------------------------------- ask, then build
const ASKED = { status: 'question', question: { question: 'I cannot do <that>. What would help?', options: [{ label: 'Checklist', result: 'A list you tick by hand.' }, { label: 'Demo & panel', result: 'Made-up data.' }], round: 1 } };
function asking({ answer = async () => ({ ok: true }) } = {}) {
    const answers = []; const started = []; let status = ASKED;
    const t = setup();
    const builds = {
        start: async (a) => { started.push(a); t.db.tables.projects.push({ id: 'p1', creator_id: a.userId, title: 'T', status: 'building', preview_url: null }); return { ok: true, projectId: 'p1' }; },
        answer: async (a) => { answers.push(a); const r = await answer(a); if (r.ok) { status = { status: 'ready' }; t.db.tables.projects[0].preview_url = PREVIEW; } return r; },
        progress: async () => status,
    };
    const link = createLinkService({ supabase: t.db, now: () => 1_000_000 });
    let clock = 1_000_000;
    const bot = createBot({ api: t.api, db: t.db, link, builds, suggestions: { fetch: async () => IDEAS }, events: t.events, config: { pollMs: 1000, editMinMs: 0, previewWaitMs: 2000 }, now: () => clock, sleep: async (ms) => { clock += ms; }, log: { warn() {} } });
    return { bot, api: t.api, events: t.events, answers, started, tick: (ms) => { clock += ms; } };
}
const questionMessage = (t) => t.api.sent().find((c) => c.extra?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data?.startsWith('q:'));

test('a question is shown with its options and "something else", escaped, and no failure is reported', async () => {
    const t = asking(); await t.bot.handleUpdate(msg('control my lights')); await settle();
    const m = questionMessage(t);
    assert.ok(m.text.includes('I cannot do &lt;that&gt;.') && m.text.includes('2. <b>Demo &amp; panel</b>\nMade-up data.'));
    assert.deepEqual(m.extra.reply_markup.inline_keyboard.map((r) => [r[0].text, r[0].callback_data]), [['1. Checklist', 'q:p1:1:0'], ['2. Demo & panel', 'q:p1:1:1'], [STRINGS.en.askOther, 'q:p1:1:o']]);
    assert.ok(t.events.names().includes('question_shown') && !t.events.names().includes('build_failed'));
    assert.equal(t.bot._state().active, 0);
});

test('tapping an option builds it and delivers the app', async () => {
    const t = asking(); await t.bot.handleUpdate(msg('control my lights')); await settle();
    await t.bot.handleUpdate(cb('q:p1:1:1')); await settle();
    assert.deepEqual(t.answers, [{ projectId: 'p1', userId: 'tg_42', round: 1, option: 1 }]);
    assert.ok(t.api.texts().some((x) => x.includes('Building: Demo &amp; panel')));
    assert.ok(t.api.texts().some((x) => x.includes(PREVIEW)));
    assert.equal(t.events.list.find((e) => e.event === 'question_answered').props.command, 'callback');
    assert.equal(t.started.length, 1);
});

test('a typed number picks the option, other typed words answer in the person\'s own words', async () => {
    for (const [typed, expected] of [['2', { option: 1 }], ['just a diary please', { text: 'just a diary please' }], ['7', { text: '7' }]]) {
        const t = asking(); await t.bot.handleUpdate(msg('control my lights')); await settle();
        await t.bot.handleUpdate(msg(typed)); await settle();
        assert.deepEqual(t.answers, [{ projectId: 'p1', userId: 'tg_42', round: 1, ...expected }], typed);
        assert.equal(t.started.length, 1, 'not a new build');
    }
});

test('"something else" asks for words; a greeting is still not an answer; an old message starts a new build', async () => {
    const t = asking(); await t.bot.handleUpdate(msg('control my lights')); await settle();
    await t.bot.handleUpdate(cb('q:p1:1:o'));
    assert.equal(t.api.last().text, STRINGS.en.askType);
    await t.bot.handleUpdate(msg('hello'));
    assert.equal(t.answers.length, 0);
    t.tick(61 * 60 * 1000);
    await t.bot.handleUpdate(msg('a snake game')); await settle();
    assert.equal(t.answers.length, 0); assert.equal(t.started.length, 2);
});

test('a question that was already answered says so', async () => {
    const t = asking({ answer: async () => ({ ok: false, status: 409 }) });
    await t.bot.handleUpdate(cb('q:p1:1:0')); await settle();
    assert.ok(t.api.texts().includes(STRINGS.en.askGone));
    assert.equal(t.bot._state().active, 0);
});

test('the loopback adapter says it can show a question and sends the answer', async () => {
    const { createLoopbackBuilds } = await import('../../lib/telegram/pipeline.js');
    const calls = [];
    const b = createLoopbackBuilds({ baseUrl: 'http://x', secret: 's'.repeat(32), fetchImpl: async (url, o = {}) => { calls.push({ url, body: o.body && JSON.parse(o.body) }); return new Response(url.endsWith('/generate') ? 'data: {"type":"queued","projectId":"p9"}\n\n' : '{}', { status: 200 }); } });
    await b.start({ prompt: 'x', userId: 'u', userName: 'n' }); await b.progress('p9'); await b.answer({ projectId: 'p9', userId: 'u', option: 0, round: 1 });
    assert.deepEqual(calls[0].body.capabilities, ['ask', 'notes', 'answer', 'openQuestions']);
    assert.equal(calls[1].url, 'http://x/api/projects/p9/progress?ask=1&notes=1&answer=1&openQuestions=1');
    assert.equal(calls[2].url, 'http://x/api/projects/p9/answer');
    assert.deepEqual(calls[2].body, { userId: 'u', option: 0, round: 1, source: 'telegram', capabilities: ['ask', 'notes'] });
});

test('a finished build says what it did, what was not checked and what next, in the builder\'s own words', async () => {
    const t = setup({ script: [{ status: 'ready', notes: { changed: 'A <booking> form.', unchecked: 'Not tried yet: press Save.', next: 'Send me your number.' } }] });
    await t.bot.handleUpdate(msg('a booking page for my salon'));
    for (let i = 0; i < 100 && !t.api.sent().some((m) => /Not tried yet/.test(m.text)); i++) await settle();
    const text = t.api.sent().map((m) => m.text).find((x) => /Not tried yet/.test(x));
    assert.ok(text.includes('A &lt;booking&gt; form.')); assert.match(text, /Send me your number\./);
    assert.ok(text.indexOf(PREVIEW) < text.indexOf('Not tried yet'));
});

test('a finished build lists what was tried on it, what did not work and what could not be tried, in the payload\'s words', async () => {
    const selfTest = { lang: 'en', machine: false, headings: { tested: 'Tried on a phone-sized screen', failed: 'Didn\'t work', untested: 'Couldn\'t test' },
        tested: [{ status: 'passed', text: 'Opens <fine>.' }, { status: 'repaired', text: 'Fixed automatically: saving.' }],
        failed: [{ status: 'not_repaired', text: 'Deleting did not work.' }], untested: ['Emailed sign-in codes.'] };
    const t = setup({ script: [{ status: 'ready', notes: { changed: 'A habit tracker.' }, selfTest }] });
    await t.bot.handleUpdate(msg('a habit tracker'));
    for (let i = 0; i < 100 && !t.api.sent().some((m) => /Couldn't test/.test(m.text)); i++) await settle();
    const text = t.api.sent().map((m) => m.text).find((x) => /Couldn't test/.test(x));
    assert.ok(text, 'the list is in the ready message');
    assert.match(text, /<b>Tried on a phone-sized screen<\/b>\n\u{2705} Opens &lt;fine&gt;\.\n\u{1F527} Fixed automatically: saving\./u);
    assert.match(text, /<b>Didn't work<\/b>\n\u{274C} Deleting did not work\./u);
    assert.match(text, /\u{25AB}\u{FE0F} Emailed sign-in codes\./u);
    assert.ok(text.indexOf('A habit tracker.') < text.indexOf('Tried on'));
});

test('without a selfTest field the ready message is as before', async () => {
    const t = setup({ script: [{ status: 'ready', notes: { changed: 'A habit tracker.' } }] });
    await t.bot.handleUpdate(msg('a habit tracker'));
    for (let i = 0; i < 100 && !t.api.sent().some((m) => /A habit tracker\./.test(m.text)); i++) await settle();
    const text = t.api.sent().map((m) => m.text).find((x) => /A habit tracker\./.test(x));
    assert.ok(text && !/<b>Tried|\u{2705} |\u{274C}/u.test(text));
});

test('a question is answered in words: no app, and nothing counted against the chat\'s builds', async () => {
    const t = setup({ script: [{ status: 'reply', reply: 'I make <web> apps. What shall I build?' }], config: { chatBuildsPerHour: 1, anonBuildsPerDay: 1 } });
    const answered = () => t.events.names().filter((n) => n === 'answer_shown').length;
    for (const n of [1, 2, 3]) {
        await t.bot.handleUpdate(msg('what can you make for my shop?'));
        for (let i = 0; i < 100 && answered() < n; i++) await settle();
        assert.equal(answered(), n); assert.equal(t.started.length, n, 'a reply never uses up the chat\'s builds');
    }
    assert.match(JSON.stringify(t.api), /I make &lt;web&gt; apps/);
});

// ---------------------------------------------------------------- questions that don't stop the build
const OPEN = () => [
    { id: 'shop.whatsapp_number', status: 'open', question: 'What WhatsApp number should <orders> go to?', usingNow: 'Use a sample number for now', free: 'Type your number',
        options: [{ id: 'sample', label: 'Use a sample number for now', recommended: true }, { id: 'copy', label: 'Customers copy their order', recommended: false }] },
    { id: 'shop.products', status: 'open', question: 'What do you sell?', usingNow: 'Keep the sample products', free: 'Describe your products',
        options: [{ id: 'sample', label: 'Keep the sample products', recommended: true }] },
];

function openSetup(lang = 'en') {
    const calls = { keep: [], tweak: [] };
    const t = setup({ script: [{ status: 'ready', openQuestions: OPEN() }], more: {
        keepOpen: async (a) => { calls.keep.push(a); return { ok: true }; },
        tweak: async (a) => { calls.tweak.push(a); return { ok: true }; },
        openQuestions: async () => OPEN(),
    } });
    return { t, calls, lang };
}
const cardsShown = (t) => t.api.sent().filter((m) => m.extra?.reply_markup?.inline_keyboard?.flat().some((b) => b.callback_data?.startsWith('oq:')));

test('open questions: after the ready message, one card per question, the recommended answer marked, "type your own" where it fits', async () => {
    const { t } = openSetup();
    await t.bot.handleUpdate(msg('a shop for my bakery', { lang: 'es' }));
    for (let i = 0; i < 100 && cardsShown(t).length < 2; i++) await settle();
    const cards = cardsShown(t);
    assert.equal(cards.length, 2);
    const ready = t.api.sent().findIndex((m) => m.text.includes(PREVIEW));
    assert.ok(ready >= 0 && ready < t.api.sent().indexOf(cards[0]), 'the cards come after the app is ready');
    assert.ok(t.api.sent().some((m) => m.text.includes(STRINGS.es.oqHeading)), 'chrome strings in the chat language');
    assert.ok(cards[0].text.includes('&lt;orders&gt;'), 'question text is escaped');
    const buttons = cards[0].extra.reply_markup.inline_keyboard.flat();
    assert.match(buttons[0].text, new RegExp(STRINGS.es.oqRecommended));
    assert.deepEqual(buttons.map((b) => b.callback_data), ['oq:p1:0:0', 'oq:p1:0:1', 'oq:p1:0:o']);
    assert.ok(t.events.names().includes('open_questions_shown'));
});

test('open questions: the recommended answer is kept with no change; another answer is a change through the tweak path', async () => {
    const { t, calls } = openSetup();
    await t.bot.handleUpdate(msg('a shop for my bakery'));
    for (let i = 0; i < 100 && cardsShown(t).length < 2; i++) await settle();
    await t.bot.handleUpdate(cb('oq:p1:1:0')); await settle();
    assert.deepEqual(calls.keep, [{ projectId: 'p1', userId: 'tg_42', questionId: 'shop.products' }]);
    assert.equal(calls.tweak.length, 0, 'keeping the default builds nothing');
    assert.ok(t.api.texts().some((x) => x.includes('Keeping: Keep the sample products')));
    await t.bot.handleUpdate(cb('oq:p1:0:1')); await settle();
    assert.equal(calls.tweak.length, 1);
    assert.deepEqual(calls.tweak[0].openAnswer, { questionId: 'shop.whatsapp_number', option: 'copy' });
    assert.ok(t.api.texts().some((x) => x.includes(STRINGS.en.oqAnswered)));
    await t.bot.handleUpdate(cb('oq:p1:0:1')); await settle();
    assert.equal(calls.tweak.length, 1, 'an answered question is not answered twice');
    assert.ok(t.api.texts().some((x) => x.includes(STRINGS.en.oqGone)));
    assert.equal(t.events.names().filter((n) => n === 'open_question_answered').length, 2);
    assert.equal(t.started.length, 1, 'answers never start a new build');
});

test('open questions: "type your own" then a typed reply answers the question, not a new build', async () => {
    const { t, calls } = openSetup();
    await t.bot.handleUpdate(msg('a shop for my bakery'));
    for (let i = 0; i < 100 && cardsShown(t).length < 2; i++) await settle();
    await t.bot.handleUpdate(cb('oq:p1:0:o')); await settle();
    await t.bot.handleUpdate(msg('+34 600 123 456')); await settle();
    assert.deepEqual(calls.tweak.map((c) => c.openAnswer), [{ questionId: 'shop.whatsapp_number', text: '+34 600 123 456' }]);
    assert.equal(t.started.length, 1);
    // a reply to a card's message answers that card too
    const products = cardsShown(t)[1];
    await t.bot.handleUpdate(msg('Sourdough 5 EUR, croissants 2 EUR', { extra: { reply_to_message: { message_id: products.message_id } } }));
    await settle();
    assert.deepEqual(calls.tweak.at(-1).openAnswer, { questionId: 'shop.products', text: 'Sourdough 5 EUR, croissants 2 EUR' });
    assert.equal(t.started.length, 1);
    // and a plain message afterwards is a new build request again
    await t.bot.handleUpdate(msg('a quiz about birds')); await settle();
    assert.equal(t.started.length, 2, 'a plain message is a build request, not an answer');
});
