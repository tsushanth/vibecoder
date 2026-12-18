import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackendPlan, REFERENCE_HTML } from '../../lib/backendplan.js';
import { parseSchemaFile, schemaProblems } from '../../lib/dataschema.js';
import { HONEST_RULES, HONEST_RULES_INBOX } from '../../lib/collab.js';
import { buildMessages } from '../../lib/generate.js';
import { INBOX_SEND_NOTICE, NOTICE_MISSING_PROBLEM, inboxOn } from '../../lib/inbox.js';
import { VIBE_RULES, withVibeRules } from '../../lib/vibe.js';

const schema = (tables) => JSON.stringify({ version: 1, tables });
const orders = { access: 'inbox', columns: { item: { type: 'text', required: true }, note: { type: 'text' } } };
const WORDS = 'an ordering page where my customers sign in and I can see all the orders they send me';
const withEnv = (v, fn) => { const was = process.env.INBOX_ENABLED; if (v === undefined) delete process.env.INBOX_ENABLED; else process.env.INBOX_ENABLED = v; try { return fn(); } finally { if (was === undefined) delete process.env.INBOX_ENABLED; else process.env.INBOX_ENABLED = was; } };

test('the level is off unless the switch is exactly "true"', () => {
    assert.equal(inboxOn({}), false);
    assert.equal(inboxOn({ INBOX_ENABLED: 'on' }), false);
    assert.equal(inboxOn({ INBOX_ENABLED: 'true' }), true);
});

test('an inbox table is refused with the switch off and accepted with it on; sensitive columns are refused either way', () => {
    withEnv(undefined, () => assert.equal(parseSchemaFile(schema({ orders })).ok, false));
    withEnv('true', () => {
        assert.equal(parseSchemaFile(schema({ orders })).ok, true);
        const bad = parseSchemaFile(schema({ orders: { access: 'inbox', columns: { card_number: { type: 'text' } } } }));
        assert.equal(bad.ok, false);
        assert.match(bad.problems.join(' '), /inbox table cannot have a column/);
    });
});

test('the app must show the notice next to an inbox table', () => {
    withEnv('true', () => {
        const code = (html) => ({ 'vibe.schema.json': schema({ orders }), 'index.html': `<script src="vibe.js"></script><script>vibe.auth.user(); vibe.db.from("orders").insert({item:"a"});</script>${html}` });
        assert.ok(schemaProblems(code('<p>hi</p>')).includes(NOTICE_MISSING_PROBLEM));
        assert.ok(!schemaProblems(code(`<p>${INBOX_SEND_NOTICE}</p>`)).includes(NOTICE_MISSING_PROBLEM));
    });
});

test('a request for the maker to read entries is built on an inbox table when the level is on, and only explained when it is off', () => {
    const base = 'BASE\n- Use localStorage to persist user data where it makes sense\n';
    const off = createBackendPlan({ enabled: true, vibeOn: true, words: WORDS });
    const on = createBackendPlan({ enabled: true, vibeOn: true, words: WORDS, inbox: true });
    assert.equal(on.needs.scope, 'overview');
    assert.equal(off.required, false);
    assert.equal(on.required, true);
    assert.match(on.rules(base), /access "inbox"/);
    assert.ok(on.rules(base).includes(INBOX_SEND_NOTICE));
    assert.doesNotMatch(off.rules(base), /access "inbox"/);
});

test('a group request (an expense splitter) is not turned into an inbox build', () => {
    const plan = createBackendPlan({ enabled: true, vibeOn: true, words: 'Group expense splitter for a trip so everyone in the group sees who owes what', inbox: true });
    assert.equal(plan.needs.scope, 'overview');
    assert.equal(plan.required, false);
});

test('a first draft without an inbox table is sent back once; one with it passes', () => {
    const plan = createBackendPlan({ enabled: true, vibeOn: true, words: WORDS, inbox: true });
    const mine = { 'index.html': REFERENCE_HTML, 'vibe.schema.json': schema({ posts: { access: 'owner', columns: { text: { type: 'text' } } } }) };
    const ok = { ok: true, hasApp: true, problems: [] };
    assert.equal(plan.check(mine, ok, 0).ok, false);
    assert.match(plan.check(mine, ok, 0).problems.join(' '), /no table uses access "inbox"/);
    const good = { ...mine, 'vibe.schema.json': schema({ orders }) };
    assert.equal(plan.check(good, ok, 0).ok, true);
    assert.equal(plan.finish(good).record.inbox, true);
});

test('an existing table is never switched to inbox: the build is closed back to what it was', () => {
    const existing = { 'index.html': 'x', 'vibe.schema.json': schema({ orders: { access: 'owner', columns: { item: { type: 'text' } } } }) };
    const plan = createBackendPlan({ enabled: true, vibeOn: true, kind: 'change', words: 'let me see the orders', existing, inbox: true });
    const edited = { ...existing, 'vibe.schema.json': schema({ orders: { ...orders, columns: { item: { type: 'text' } } } }) };
    assert.match(plan.check(edited, { ok: true, hasApp: true, problems: [] }, 0).problems.join(' '), /would become readable by the person who made the app/);
    const out = plan.finish(edited);
    assert.equal(JSON.parse(out.files['vibe.schema.json']).tables.orders.access, 'owner');
});

test('the honest rule changes only when the level is on, and still forbids saying anyone was notified', () => {
    assert.notEqual(HONEST_RULES_INBOX, HONEST_RULES);
    assert.match(HONEST_RULES_INBOX, /"inbox" is different/);
    assert.match(HONEST_RULES_INBOX, /never say anyone was notified/);
    assert.doesNotMatch(HONEST_RULES, /inbox/);
    const msg = (honest) => buildMessages({ rules: 'R', prompt: 'p', honest }).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    assert.ok(msg(true).includes(HONEST_RULES) && !msg(true).includes('"inbox" is different'));
    assert.ok(msg(HONEST_RULES_INBOX).includes('"inbox" is different'));
});

test('the platform rules mention the level only when it is on', () => {
    assert.equal(withVibeRules('R', true, { track: false }), `R\n${VIBE_RULES}`);
    assert.match(withVibeRules('R', true, { inbox: true }), /Access level "inbox"/);
    assert.equal(withVibeRules('R', false, { inbox: true, track: false }), 'R');
});
