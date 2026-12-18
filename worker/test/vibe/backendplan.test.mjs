import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { analyzeNeeds } from '../../lib/backendneeds.js';
import { BACKEND_MISSING_PROBLEM, NOT_SHARED_PROBLEM, BUILD_LINE, BUILD_LINE_BACKEND, BUILD_LINE_EITHER, DECIDE_RULE, EITHER_LINES, LOCAL_LINES, REFERENCE_HTML, REFERENCE_SCHEMA, closeSchema, createBackendPlan, isContactColumn, isForbiddenColumn, schemaAccessProblems, usesPlatformBackend } from '../../lib/backendplan.js';
import { BUILD_RULES, buildMessages, generateApp } from '../../lib/generate.js';
import { staticChecks } from '../../lib/checks.js';
import { worker, FILE, APP } from '../collab/harness.mjs';

const { cases } = JSON.parse(fs.readFileSync(new URL('../fixtures/backend-prompts.json', import.meta.url)));
const SERVER = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');

const schema = (tables) => JSON.stringify({ version: 1, tables });
const table = (access, columns = { title: { type: 'text' } }) => ({ access, columns });
const withSchema = (tables, html = '<p>x</p>') => ({ 'index.html': html, 'vibe.schema.json': schema(tables) });
const tablesOf = (files) => JSON.parse(files['vibe.schema.json']).tables;
const PLATFORM = { 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA };
const on = (words, extra = {}) => createBackendPlan({ enabled: true, vibeOn: true, words, ...extra });
const OK = { ok: true, hasApp: true, problems: [] };

test('the request detector agrees with the hand-written prompt set', () => {
    const wrong = cases.filter((c) => { const n = analyzeNeeds(c.p); return n.backend !== c.backend || (c.scope && n.scope !== c.scope); });
    assert.deepEqual(wrong.map((c) => c.p), []);
});

test('the words the worker wraps around a change are not themselves read as a request for accounts', () => {
    assert.equal(analyzeNeeds('The creator wants this change to their web app:\n\n"make the buttons blue"\n\nRead all existing files first, then make ONLY the changes needed. Keep everything working.').backend, false);
    assert.equal(analyzeNeeds('Customize this web application:\n\nOriginal app: "Timer"\nCustomization request: "dark colours"\n\nRead all existing files first, then apply the changes. Keep all features working.').backend, false);
});

test('off, or without the platform, there is no plan', () => {
    assert.equal(createBackendPlan({ enabled: false, vibeOn: true, words: 'todo list with login' }), null);
    assert.equal(createBackendPlan({ enabled: true, vibeOn: false, words: 'todo list with login' }), null);
});

test('a new app the detector says nothing about gets a choice instead of "use localStorage", and no backend block', () => {
    const plan = on('a pomodoro timer');
    const base = SERVER.slice(SERVER.indexOf('const CLAUDE_MD = `'), SERVER.indexOf('function setupProjectFolder'));
    const rules = plan.rules(base);
    for (const [from, to] of Object.entries(EITHER_LINES)) { assert.ok(base.includes(from) && !rules.includes(from) && rules.includes(to)); }
    assert.doesNotMatch(rules, /NEEDS THE PLATFORM BACKEND|CANNOT READ/);
    const user = buildMessages({ rules, prompt: 'a pomodoro timer', data: plan.turn })[1].content;
    assert.ok(user.includes(BUILD_LINE_EITHER) && user.endsWith(DECIDE_RULE));
});

test('a change that asks for nothing of the kind gets exactly the same prompt', () => {
    const plan = on('make the buttons blue', { kind: 'tweak', existing: { 'index.html': 'a' } });
    assert.equal(plan.rules('RULES'), 'RULES');
    assert.equal(plan.turn, null);
});

test('a request for accounts gets the backend block, and the lines saying to keep records on the device are replaced', () => {
    const plan = on('Todo list with login so my tasks are saved in the cloud');
    const base = SERVER.slice(SERVER.indexOf('const CLAUDE_MD = `'), SERVER.indexOf('function setupProjectFolder'));
    for (const line of Object.keys(LOCAL_LINES)) assert.ok(base.includes(line), `the base rules still carry: ${line}`);
    const rules = plan.rules(base);
    for (const [from, to] of Object.entries(LOCAL_LINES)) { assert.ok(!rules.includes(from)); assert.ok(rules.includes(to)); }
    assert.match(rules, /THIS REQUEST NEEDS THE PLATFORM BACKEND/);
    assert.match(rules, /EVERY table uses "owner"/);
    assert.ok(BUILD_RULES.includes(BUILD_LINE));
    const [system, user] = buildMessages({ rules, prompt: 'x', data: plan.turn });
    assert.ok(!user.content.includes(BUILD_LINE) && user.content.includes(BUILD_LINE_BACKEND));
    assert.ok(user.content.endsWith(plan.turn.rule));
    assert.ok(system.content.startsWith(rules));
    const change = buildMessages({ rules, kind: 'tweak', prompt: 'x', existing: { 'index.html': 'a' }, data: plan.turn })[1].content;
    assert.ok(!change.includes(BUILD_LINE) && change.endsWith(plan.turn.rule));
});

test('a request where one person must read the others gets no backend block, only the warning', () => {
    const plan = on('Appointment booking for my barber shop: customers pick a slot and I see the bookings');
    assert.equal(plan.required, false);
    assert.equal(plan.turn, null);
    assert.match(plan.rules('R'), /ONE PERSON CANNOT READ OTHER PEOPLE'S ENTRIES/);
    assert.doesNotMatch(plan.rules('R'), /NEEDS THE PLATFORM BACKEND/);
});

test('the reference app in the rules passes the platform checks and the floor for a public board', () => {
    assert.deepEqual(staticChecks(PLATFORM, { vibe: true }).problems, []);
    assert.deepEqual(schemaAccessProblems(PLATFORM, { scope: 'public', baseline: null }), []);
    assert.ok(usesPlatformBackend(PLATFORM));
});

test('column names: credentials are never stored, contact details are never public', () => {
    for (const c of ['password', 'user_password', 'passwordhash', 'pwd', 'cvv', 'card_number', 'credit_card', 'ssn', 'passport_no', 'national_id']) assert.ok(isForbiddenColumn(c), c);
    for (const c of ['title', 'card', 'card_title', 'flash_card', 'passenger', 'score', 'hotel', 'compass']) assert.ok(!isForbiddenColumn(c), c);
    for (const c of ['email', 'contact_email', 'phone', 'phone_number', 'home_address', 'whatsapp', 'birth_date', 'tel', 'owner_id', 'api_token']) assert.ok(isContactColumn(c), c);
    for (const c of ['title', 'message', 'display_name', 'hotel', 'adobe', 'guide', 'author', 'rating']) assert.ok(!isContactColumn(c), c);
});

test('floor on a new app: no table every signed-in person can write, nothing public that was not asked for, no public contact details', () => {
    const shared = withSchema({ list: table('authenticated') });
    assert.match(schemaAccessProblems(shared, { scope: 'none', baseline: null })[0], /"authenticated"/);
    assert.equal(tablesOf(closeSchema(shared, { scope: 'none', baseline: null }).files).list.access, 'owner');
    const open = withSchema({ notes: table('public_read') });
    assert.match(schemaAccessProblems(open, { scope: 'personal', baseline: null })[0], /nothing public was asked for/);
    assert.equal(tablesOf(closeSchema(open, { scope: 'personal', baseline: null }).files).notes.access, 'owner');
    assert.deepEqual(schemaAccessProblems(open, { scope: 'public', baseline: null }), []);
    const leaky = withSchema({ posts: table('public_read', { text: { type: 'text' }, email: { type: 'text' } }) });
    assert.match(schemaAccessProblems(leaky, { scope: 'public', baseline: null })[0], /contact or personal details \(email\)/);
    assert.equal(tablesOf(closeSchema(leaky, { scope: 'public', baseline: null }).files).posts.access, 'owner');
    assert.deepEqual(schemaAccessProblems(withSchema({ mine: table('owner', { email: { type: 'text' }, address: { type: 'text' } }) }), { scope: 'personal', baseline: null }), []);
});

test('floor on a change: what the app already had is left alone, and nothing is opened further', () => {
    const had = { board: table('public_read'), diary: table('owner'), team: table('authenticated') };
    assert.deepEqual(schemaAccessProblems(withSchema(had), { scope: 'none', baseline: had }), []);
    for (const wider of ['public_read', 'authenticated']) {
        const files = withSchema({ ...had, diary: table(wider) });
        assert.match(schemaAccessProblems(files, { scope: 'public', baseline: had })[0], /readable by more people than before/);
        assert.equal(tablesOf(closeSchema(files, { scope: 'public', baseline: had }).files).diary.access, 'owner');
    }
    const added = withSchema({ diary: table('owner'), wall: table('public_read') });
    assert.equal(schemaAccessProblems(added, { scope: 'none', baseline: { diary: table('owner') } }).length, 1);
    assert.deepEqual(schemaAccessProblems(added, { scope: 'public', baseline: { diary: table('owner') } }), [], 'a public board that was asked for');
    const contact = withSchema({ board: table('public_read', { title: { type: 'text' }, phone: { type: 'text' } }) });
    assert.equal(schemaAccessProblems(contact, { scope: 'none', baseline: had }).length, 1);
});

test('check: a missing backend is soft and asked for once; an open table is hard on the first draft; a credential column always', () => {
    const plan = on('Todo list with login');
    const local = { 'index.html': '<p>local</p>' };
    const first = plan.check(local, OK, 0);
    assert.deepEqual([first.ok, first.soft, first.problems], [false, true, [BACKEND_MISSING_PROBLEM]]);
    assert.equal(plan.check(local, OK, 1), OK);
    assert.equal(plan.check(local, OK, undefined), OK, 'other callers are not asked to add a backend');
    const open = { ...PLATFORM, 'vibe.schema.json': schema({ posts: table('authenticated') }) };
    assert.equal(plan.check(open, OK, 0).soft, undefined);
    assert.equal(plan.check(open, OK, 1), OK, 'closed by finish');
    assert.equal(plan.check(open, OK, undefined).ok, false);
    const secret = { ...PLATFORM, 'vibe.schema.json': schema({ posts: table('owner', { password: { type: 'text' } }) }) };
    for (const pass of [0, 1, undefined]) assert.equal(plan.check(secret, OK, pass).ok, false);
    const broken = { ok: false, hasApp: true, problems: ['boom'] };
    assert.equal(plan.check(local, broken, 0).soft, undefined, 'a broken draft stays hard');
    assert.deepEqual(plan.check(local, broken, 0).problems, ['boom', BACKEND_MISSING_PROBLEM]);
});

test('check: a board whose every table is private to its author is asked about once, softly; a shared table, a personal request and later passes are left alone', () => {
    const board = on('A guestbook where visitors leave a message and everyone can read all the messages');
    assert.equal(board.needs.scope, 'public');
    const hidden = { ...PLATFORM, 'vibe.schema.json': schema({ posts: table('owner'), settings: table('private') }) };
    const found = board.check(hidden, OK, 0);
    assert.deepEqual([found.ok, found.soft, found.problems], [false, true, [NOT_SHARED_PROBLEM]]);
    assert.equal(board.check(hidden, OK, 1), OK, 'asked once only');
    assert.equal(board.check(hidden, OK, undefined), OK, 'other callers are not asked');
    assert.equal(board.check(PLATFORM, OK, 0), OK, 'a public_read table is what was asked');
    const mixed = { ...PLATFORM, 'vibe.schema.json': schema({ posts: table('public_read'), drafts: table('owner') }) };
    assert.equal(board.check(mixed, OK, 0), OK);
    const mine = on('Todo list with login so my tasks are saved in the cloud');
    assert.equal(mine.check({ ...PLATFORM, 'vibe.schema.json': schema({ todos: table('owner') }) }, OK, 0), OK, 'a personal request wants owner tables');
});

const llmOf = (...texts) => { const calls = []; return { calls, chat: async ({ messages }) => { calls.push(messages.map((m) => m.content)); return { text: texts[Math.min(calls.length - 1, texts.length - 1)], costUsd: 0.001 }; } }; };
const reply = (files) => Object.entries(files).map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n');
async function build(words, ...texts) {
    const plan = on(words);
    const llm = llmOf(...texts);
    const r = await generateApp({ prompt: words, llm, models: ['a'], rules: plan.rules('R'), data: plan.turn, check: (files, at) => plan.check(files, staticChecks(files, { vibe: true }), at?.pass) });
    return { r, llm, done: r.ok ? plan.finish(r.files) : null };
}

test('a draft that ignores the request is sent back once, and a working draft is never lost', async () => {
    const { r, llm, done } = await build('Todo list with login', FILE, FILE);
    assert.equal(llm.calls.length, 2);
    assert.match(llm.calls[1].at(-1), /keeps everything on this device/);
    assert.equal(r.ok, true);
    assert.equal(r.files['index.html'], APP);
    assert.deepEqual(done.record, { scope: 'personal', asked: true, used: false, deviceOnly: true, notice: 'en' }); // delivered on the device: the app says so
    assert.match(done.files['index.html'], /id="vibe-device-notice"/);
});

test('a repair that uses the platform is what ships', async () => {
    const owner = { ...PLATFORM, 'vibe.schema.json': REFERENCE_SCHEMA.replace('public_read', 'owner') };
    const { r, llm, done } = await build('Todo list with login', FILE, reply(owner));
    assert.equal(llm.calls.length, 2);
    assert.equal(r.ok, true);
    assert.deepEqual(done.record, { scope: 'personal', asked: true, used: true });
});

test('a table the repair leaves open ships closed', async () => {
    const open = { ...PLATFORM, 'vibe.schema.json': REFERENCE_SCHEMA.replace('public_read', 'authenticated') };
    const { r, done } = await build('Todo list with login', reply(open), reply(open));
    assert.equal(r.ok, true);
    assert.equal(tablesOf(done.files).posts.access, 'owner');
    assert.equal(done.record.closed, 1);
});

test('a password column is never shipped', async () => {
    const bad = { ...PLATFORM, 'vibe.schema.json': REFERENCE_SCHEMA.replace('"author"', '"password":{"type":"text"},"author"') };
    const { r } = await build('Todo list with login', reply(bad), reply(bad));
    assert.equal(r.ok, false);
});

const ENV = { VIBE_PROXY_ENABLED: 'true' };
const built = (env, prompt) => worker(FILE, async (w) => {
    const health = await w.health();
    await w.generate({ prompt, callbackUrl: w.callbackUrl });
    await w.called();
    return { health, system: w.providerCalls[0].messages[0].content, user: w.providerCalls[0].messages[1].content, calls: w.providerCalls.length, log: w.log() };
}, env);

test('the worker with both switches off sends the prompt it always sent', async () => {
    const r = await built(ENV, 'Todo list with login');
    assert.deepEqual([r.health.signInCode, r.health.backendRules, r.calls], [false, false, 1]);
    assert.doesNotMatch(r.system, /requestCode|NEEDS THE PLATFORM BACKEND/);
    assert.ok(r.user.includes(BUILD_LINE));
});

test('the worker with the switches on teaches the code sign-in and the backend block', async () => {
    const r = await built({ ...ENV, AUTH_CODE_ENABLED: 'true', BACKEND_RULES_ENABLED: 'true' }, 'Todo list with login');
    assert.deepEqual([r.health.signInCode, r.health.backendRules, r.calls], [true, true, 2]);
    assert.match(r.system, /Sign-in by emailed code/);
    assert.match(r.system, /NEEDS THE PLATFORM BACKEND/);
    assert.ok(!r.user.includes(BUILD_LINE) && r.user.includes(BUILD_LINE_BACKEND));
    assert.match(r.log, /"data":\{"scope":"personal","asked":true,"used":false,"deviceOnly":true,"notice":"en"\}/);
    assert.doesNotMatch(r.log.match(/\{"ts".*build_outcome.*\}/)[0], /Todo list/);
});

test('the switches do nothing without the platform', async () => {
    const r = await built({ AUTH_CODE_ENABLED: 'true', BACKEND_RULES_ENABLED: 'true' }, 'Todo list with login');
    assert.equal(r.health.signInCode, false);
    assert.doesNotMatch(r.system, /requestCode|NEEDS THE PLATFORM BACKEND/);
});
