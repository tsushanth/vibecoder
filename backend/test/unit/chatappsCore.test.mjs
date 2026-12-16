import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeChatDb, fakeEvents, fakeBuilds, until, FAST, PREVIEW, THUMB } from '../helpers/chatappsFakes.mjs';
const { createChatCore, tx, CAPABILITIES } = await import('../../lib/chatapps/core.js');
const { createChatStore } = await import('../../lib/chatapps/store.js');
const { createLinkService } = await import('../../lib/telegramLink.js');
const { STRINGS, LANGUAGES, KEYS } = await import('../../lib/telegram/strings.js');

/** A messenger that records everything. Threads are plain ids; a post outside a thread starts one named after the message. */
function fakeMessenger({ failPosts = false } = {}) {
    const posts = []; const updates = []; let n = 0;
    return {
        posts, updates,
        async post(conv, view, opts = {}) { if (failPosts) return null; const id = `m${++n}`; posts.push({ conv, view, opts, id }); return { id, thread: conv.thread || id }; },
        async update(ref, view) { updates.push({ ref, view }); return true; },
        threadKey: (conv) => conv?.thread || null,
        inThread: (conv, ref) => (conv.thread ? conv : { ...conv, thread: ref.thread }),
        cards: () => posts.filter((p) => p.view.card),
        privates: () => posts.filter((p) => p.opts.private).map((p) => p.view.text),
    };
}

function setup({ users = [], missing = false, builds: buildOpts, config = {}, failPosts = false } = {}) {
    const db = fakeChatDb({ users, missing });
    const messenger = fakeMessenger({ failPosts });
    const events = fakeEvents();
    const builds = fakeBuilds(db, buildOpts);
    const link = createLinkService({ supabase: db });
    const store = createChatStore({ db, channel: 'slack', log: { warn() {} } });
    const core = createChatCore({ channel: 'slack', messenger, store, link, builds, events, config: { ...FAST, ...config }, log: { warn() {} } });
    return { db, messenger, events, builds, link, store, core };
}
const ann = { key: 'T1:U1', anonId: 'slack_T1_U1', displayName: 'Ann', lang: 'en' };
const bob = { key: 'T1:U2', anonId: 'slack_T1_U2', displayName: 'Bob', lang: 'en' };
const room = { thread: null, channel: 'C1' };

async function buildOne(s, actor = ann, text = 'a lunch picker for the team') {
    await s.core.handleText({ actor, conv: room, text });
    await until(() => s.messenger.cards().length > 0 && s.core._state().active === 0);
    return s.messenger.cards().at(-1);
}

test('strings: every language has the chat app keys, placeholders kept, no markup', () => {
    for (const k of ['chatHelp', 'chatLinkIntro', 'chatLinkBad', 'chatAnonCap', 'chatBusy', 'tweakConfirm', 'tweakDone', 'tweakNotOwner', 'remix', 'remixDone', 'remixOwn', 'replyToChange', 'needInvite']) {
        assert.ok(KEYS.includes(k), k);
        for (const l of LANGUAGES) {
            assert.ok(STRINGS[l][k]?.trim(), `${l}.${k}`);
            assert.doesNotMatch(STRINGS[l][k].replace(/\{prompt\}/g, ''), /[{}<>]/, `${l}.${k}`);
        }
    }
    for (const l of LANGUAGES) {
        assert.ok(STRINGS[l].tweakConfirm.includes('{prompt}'), l);
        assert.ok(STRINGS[l].chatHelp.includes('/vibebuild link') && STRINGS[l].chatLinkIntro.includes('/vibebuild link'), l);
    }
    assert.equal(tx('de', 'tweakConfirm', { prompt: 'a < b' }), 'Mache ich! Ändere: a < b'); // not escaped here: the adapters escape
});

test('build: status, progress, then a card with the live link, picture and Remix; the thread is remembered', async () => {
    const s = setup();
    const card = await buildOne(s);
    const start = s.builds.calls.start[0];
    assert.equal(start.source, 'slack');
    assert.deepEqual(start.capabilities, [...CAPABILITIES]);
    assert.ok(!start.capabilities.includes('ask'));
    assert.equal(start.userId, 'slack_T1_U1');
    assert.match(s.messenger.posts[0].view.text, /^On it! Building: a lunch picker/);
    assert.ok(s.messenger.updates.some((u) => /Working on it/.test(u.view.text)));
    assert.equal(card.view.card.previewUrl, PREVIEW);
    assert.equal(card.view.card.imageUrl, THUMB);
    assert.deepEqual(card.view.card.buttons.map((b) => b.url ? 'url' : b.action), ['url', 'url', 'remix']);
    assert.equal(card.opts.broadcast, true);
    assert.equal(card.conv.thread, 'm1');
    const pid = start && s.db.tables.projects[0].id;
    assert.deepEqual(s.db.tables.chat_app_threads.map((r) => [r.thread_key, r.actor_key, r.project_id]), [['m1', 'T1:U1', pid]]);
    assert.equal(s.db.tables.chat_app_active.length, 0, 'the active build is cleared');
    assert.ok(s.db.tables.users.some((u) => u.user_id === 'slack_T1_U1' && u.email === null), 'the anonymous identity got a users row');
    assert.deepEqual(s.events.names().filter((e) => e.startsWith('build')), ['build_queued', 'build_finished']);
    // nothing written anywhere contains the idea
    assert.ok(!JSON.stringify(s.db.writes).includes('lunch picker'));
});

test('a reply in the app thread from its builder is a tweak; the updated card follows', async () => {
    const s = setup();
    await buildOne(s);
    const pid = s.db.tables.projects[0].id;
    await s.core.handleText({ actor: ann, conv: { ...room, thread: 'm1' }, text: 'make the buttons blue' });
    await until(() => s.messenger.cards().length === 2);
    assert.deepEqual(s.builds.calls.tweak[0], { projectId: pid, userId: 'slack_T1_U1', text: 'make the buttons blue' });
    assert.equal(s.builds.calls.start.length, 1, 'no second build');
    const card = s.messenger.cards()[1];
    assert.match(card.view.card.headline, /Your app is updated/);
    assert.equal(card.opts.broadcast, false);
    assert.ok(s.events.names().includes('tweak_finished'));
    assert.ok(!JSON.stringify(s.db.writes).includes('buttons blue'));
});

test('someone else in the thread cannot change it: told to Remix, nothing is tweaked', async () => {
    const s = setup();
    await buildOne(s);
    await s.core.handleText({ actor: bob, conv: { ...room, thread: 'm1' }, text: 'make it red' });
    assert.equal(s.builds.calls.tweak.length, 0);
    assert.equal(s.builds.calls.start.length, 1);
    assert.equal(s.messenger.privates().at(-1), STRINGS.en.tweakNotOwner);
});

test('Remix: a private copy for whoever tapped; their replies in the thread then change their copy', async () => {
    const s = setup();
    await buildOne(s);
    const pid = s.db.tables.projects[0].id;
    await s.core.handleRemix({ actor: bob, conv: { ...room, thread: 'm1' }, projectId: pid });
    assert.equal(s.builds.calls.fork[0].userId, 'slack_T1_U2');
    const copy = s.db.tables.projects.find((p) => p.creator_id === 'slack_T1_U2');
    assert.equal(s.messenger.privates().at(-1), STRINGS.en.remixDone);
    assert.match(s.messenger.posts.at(-1).view.buttons[0].url, new RegExp(`/project/${copy.id}$`));
    await s.core.handleText({ actor: bob, conv: { ...room, thread: 'm1' }, text: 'make it red' });
    await until(() => s.builds.calls.tweak.length === 1);
    assert.equal(s.builds.calls.tweak[0].projectId, copy.id);
    // the builder still changes their own app in the same thread
    await until(() => s.core._state().active === 0);
    await s.core.handleText({ actor: ann, conv: { ...room, thread: 'm1' }, text: 'bigger title' });
    await until(() => s.builds.calls.tweak.length === 2);
    assert.equal(s.builds.calls.tweak[1].projectId, pid);
});

test('Remix of your own app says so; a bad id does nothing', async () => {
    const s = setup();
    await buildOne(s);
    await s.core.handleRemix({ actor: ann, conv: { ...room, thread: 'm1' }, projectId: s.db.tables.projects[0].id });
    assert.equal(s.messenger.privates().at(-1), STRINGS.en.remixOwn);
    const before = s.messenger.posts.length;
    await s.core.handleRemix({ actor: bob, conv: room, projectId: 'not-a-uuid' });
    assert.equal(s.messenger.posts.length, before);
    assert.equal(s.builds.calls.fork.length, 0);
});

test('link: the intro points at /connect without the chat id; a minted code links the identity and moves earlier apps', async () => {
    const s = setup({ users: [{ user_id: 'real-1', email: 'ann@corp.test', display_name: 'Ann R' }] });
    await buildOne(s);
    await s.core.handleText({ actor: ann, conv: room, text: 'link' });
    const intro = s.messenger.posts.at(-1);
    assert.equal(intro.opts.private, true);
    assert.equal(intro.view.buttons[0].url, 'https://vibebuild.cc/connect?tg_id=slack');
    const { code } = s.link.mint('real-1', '1.2.3.4');
    await s.core.handleText({ actor: ann, conv: room, text: `link ${code.toLowerCase()}` });
    assert.match(s.messenger.privates().at(-1), /^Connected!/);
    assert.deepEqual(s.db.tables.chat_identities.map((r) => [r.channel, r.external_id, r.user_id]), [['slack', 'T1:U1', 'real-1']]);
    assert.equal(s.db.tables.projects[0].creator_id, 'real-1', 'the app built before linking moved to the account');
    assert.equal(s.db.tables.users.find((u) => u.user_id === 'real-1').telegram_id, undefined, 'the Telegram link column is untouched');
    await s.core.handleText({ actor: ann, conv: room, text: 'a second app' });
    await until(() => s.builds.calls.start.length === 2);
    assert.equal(s.builds.calls.start[1].userId, 'real-1');
    // a used code is refused
    await until(() => s.core._state().active === 0);
    await s.core.handleText({ actor: bob, conv: room, text: `link ${code}` });
    assert.equal(s.messenger.privates().at(-1), STRINGS.en.chatLinkBad);
});

test('limits: one build at a time per person; unlinked people get 3 builds a day', async () => {
    const s = setup({ builds: { steps: 1000 }, config: { maxWaitMs: 60_000 } });
    await s.core.handleText({ actor: ann, conv: room, text: 'first app idea here' });
    await s.core.handleText({ actor: ann, conv: room, text: 'second app idea here' });
    assert.equal(s.messenger.privates().at(-1), STRINGS.en.chatBusy);
    assert.equal(s.builds.calls.start.length, 1);

    const t = setup();
    for (let i = 0; i < 3; i++) { await t.core.handleText({ actor: ann, conv: room, text: `app number ${i} please` }); await until(() => t.core._state().active === 0); }
    await t.core.handleText({ actor: ann, conv: room, text: 'one more app please' });
    assert.equal(t.builds.calls.start.length, 3);
    assert.equal(t.messenger.privates().at(-1), STRINGS.en.chatAnonCap);
});

test('words follow the person\'s language; the server\'s 429 is a limit message; no channel access asks to be invited', async () => {
    const s = setup({ builds: { start: async () => ({ ok: false, status: 429 }) } });
    await s.core.handleText({ actor: { ...ann, lang: 'de' }, conv: room, text: 'eine App für Mittagessen' });
    assert.equal(s.messenger.posts[0].view.text, tx('de', 'confirm', { prompt: 'eine App für Mittagessen' }));
    assert.equal(s.messenger.updates.at(-1).view.text, STRINGS.de.limit);

    const f = setup({ failPosts: true });
    let asked = null; f.messenger.post = async (conv, view, opts = {}) => { if (opts.private) { asked = view.text; return { id: 'e' }; } return null; };
    await f.core.handleText({ actor: ann, conv: room, text: 'a lunch picker for the team' });
    assert.equal(asked, STRINGS.en.needInvite);
    assert.equal(f.builds.calls.start.length, 0);
});

test('help, greetings and an empty command show help instead of building', async () => {
    const s = setup();
    for (const text of ['', 'help', 'hello']) await s.core.handleText({ actor: ann, conv: room, text, viaCommand: text !== 'hello' });
    assert.equal(s.builds.calls.start.length, 0);
    assert.deepEqual(s.messenger.privates(), [STRINGS.en.chatHelp, STRINGS.en.chatHelp, STRINGS.en.chatHelp]);
});

test('without the tables (migration not applied) the whole flow still works from memory', async () => {
    const s = setup({ missing: true });
    await buildOne(s);
    await s.core.handleText({ actor: ann, conv: { ...room, thread: 'm1' }, text: 'make the buttons blue' });
    await until(() => s.builds.calls.tweak.length === 1);
});

test('after a restart, a build that was being followed still gets its card', async () => {
    const db = fakeChatDb();
    const builds = fakeBuilds(db);
    db.tables.projects.push({ id: '11111111-1111-4111-8111-111111111111', creator_id: 'slack_T1_U1', title: 'Resumed', status: 'building' });
    db.tables.chat_app_active.push({ channel: 'slack', actor_key: 'T1:U1', project_id: '11111111-1111-4111-8111-111111111111', conv: { channel: 'C1', thread: 'm9' }, status_ref: { id: 'm9', thread: 'm9' }, language: 'en', user_id: 'slack_T1_U1', started_at: new Date().toISOString() });
    const messenger = fakeMessenger();
    const core = createChatCore({ channel: 'slack', messenger, store: createChatStore({ db, channel: 'slack', log: { warn() {} } }), link: null, builds, events: fakeEvents(), config: FAST, log: { warn() {} } });
    assert.equal(await core.resumeActive(), 1);
    await until(() => messenger.cards().length === 1);
    assert.equal(messenger.cards()[0].conv.thread, 'm9');
    assert.equal(db.tables.chat_app_active.length, 0);
});
