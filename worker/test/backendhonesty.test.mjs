import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    HONESTY_IDS, MAX_SCAN_CHARS, honestyMode, honestyChecksOn, backendFirstOn, backendFindings, findingProblems, actionable, stripComments,
    BACKEND_FIRST_RULES, withBackendFirstRules, backendFirstBuildRules,
} from '../lib/backendhonesty.js';
import { analyzeNeeds, deviceSyncIntent, createCapabilityPlan, planForBuild, noticeHtml, REFERENCE_HTML, REFERENCE_SCHEMA, NOTICE } from '../lib/capabilities.js';
import { staticChecks } from '../lib/checks.js';
import { generateApp, BUILD_RULES } from '../lib/generate.js';
import { withVibeRules, VIBE_RULES } from '../lib/vibe.js';
import { APPS, REAL } from './fixtures/honesty-apps.mjs';

const FIX = JSON.parse(fs.readFileSync(new URL('./fixtures/capability-prompts.json', import.meta.url), 'utf8'));
const PAD = '<!--' + 'x'.repeat(220) + '-->';
const page = (body, script = '') => `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>t</title></head><body>${body}${PAD}<script>${script}</script></body></html>`;
const ON = { enabled: true };
const ids = (files) => backendFindings(files, ON).map((f) => f.id);
const OK = { ok: true, hasApp: true, problems: [] };

// ---------- flags
test('BACKEND_HONESTY_CHECKS: "true" acts, "report" only records, anything else is off; BACKEND_FIRST_RULES only "true"', () => {
    for (const v of [undefined, '', '1', 'TRUE', 'yes', 'on', 'false', 'Report']) {
        assert.equal(honestyMode({ BACKEND_HONESTY_CHECKS: v }), 'off', String(v));
        assert.equal(honestyChecksOn({ BACKEND_HONESTY_CHECKS: v }), false, String(v));
        assert.equal(backendFirstOn({ BACKEND_FIRST_RULES: v }), false, String(v));
    }
    assert.equal(honestyMode({}), 'off');
    assert.equal(honestyMode(undefined), 'off');
    assert.equal(honestyMode({ BACKEND_HONESTY_CHECKS: 'true' }), 'act');
    assert.equal(honestyMode({ BACKEND_HONESTY_CHECKS: 'report' }), 'report');
    assert.equal(honestyChecksOn({ BACKEND_HONESTY_CHECKS: 'report' }), false);
    assert.equal(honestyChecksOn({ BACKEND_HONESTY_CHECKS: 'true' }), true);
    assert.equal(backendFirstOn({ BACKEND_FIRST_RULES: 'true' }), true);
});

test('the ids are stable strings', () => {
    assert.deepEqual({ ...HONESTY_IDS }, { LOCAL_DB: 'backend.localstorage_as_database', FAKE_LOGIN: 'backend.fake_login', MOCK_DB: 'backend.mock_data_as_database' });
    assert.throws(() => { 'use strict'; HONESTY_IDS.LOCAL_DB = 'x'; });
});

// ---------- comments
test('stripComments removes comments and keeps strings and URLs', () => {
    assert.equal(stripComments('a // c\nb /* x */ c <!-- h --> "http://x" d').replace(/\s+/g, ' '), 'a b c "http://x" d');
    assert.equal(stripComments("var s = '// not a comment'; // real"), "var s = '// not a comment'; ");
    assert.equal(stripComments('/* unterminated').trim(), '');
});

// ---------- localStorage as the database
const TODO_LOCAL = { 'index.html': page('<ul id="l"></ul><button id="a">Add</button>', "var tasks = JSON.parse(localStorage.getItem('tasks') || '[]'); function save(){ localStorage.setItem('tasks', JSON.stringify(tasks)); }") };

test('records kept only in localStorage are a finding; findings are [{ id, file }] and never carry content', () => {
    const f = backendFindings(TODO_LOCAL, ON);
    assert.deepEqual(f, [{ id: HONESTY_IDS.LOCAL_DB, file: 'index.html' }]);
    assert.deepEqual(backendFindings(TODO_LOCAL), []);
    assert.deepEqual(backendFindings(TODO_LOCAL, { enabled: false }), []);
});

test('preference, draft and login-state keys are not records; whole words only, so reviews and workout_sessions are', () => {
    const files = { 'index.html': page('<button id="t">Theme</button>', "localStorage.setItem('theme', 'dark'); localStorage.setItem('lang','es'); const K='draft_text'; localStorage.setItem(K, ta.value); localStorage.setItem('loggedIn','1'); localStorage.setItem('themeMode','x'); localStorage.setItem('currentUser','a');") };
    assert.deepEqual(ids(files), []);
    for (const key of ['reviews', 'workout_sessions', 'author_posts', 'loggedMeals', 'conversions']) assert.deepEqual(ids({ 'index.html': page('', `localStorage.setItem('${key}', '[]');`) }), [HONESTY_IDS.LOCAL_DB], key);
});

test('storage reached through an alias, a constant key or bracket assignment is still seen', () => {
    assert.equal(ids({ 'index.html': page('', "const db = window.localStorage; db.setItem('orders', '[]');") })[0], HONESTY_IDS.LOCAL_DB);
    assert.equal(ids({ 'index.html': page('', "const KEY = 'notes'; localStorage.setItem(KEY, JSON.stringify(n));") })[0], HONESTY_IDS.LOCAL_DB);
    assert.equal(ids({ 'index.html': page('', "localStorage['posts'] = JSON.stringify(p);") })[0], HONESTY_IDS.LOCAL_DB);
    assert.equal(ids({ 'app.js': "indexedDB.open('db', 1);", 'index.html': page('') })[0], HONESTY_IDS.LOCAL_DB);
});

test('an app on the platform backend is never reported, and it takes the schema as well as vibe.auth and vibe.db to count as one', () => {
    const real = { 'index.html': REFERENCE_HTML + "<script>localStorage.setItem('tasks','[]'); const users=[{a:1,b:2},{a:3,b:4}];</script>", 'vibe.schema.json': REFERENCE_SCHEMA };
    assert.deepEqual(ids(real), []);
    const noSchema = { 'index.html': real['index.html'] };
    assert.deepEqual(ids(noSchema), [HONESTY_IDS.LOCAL_DB, HONESTY_IDS.MOCK_DB]); // survives the removal of the schema requirement
});

// ---------- fake login: a sign-in FORM checked in the page
const FORM = '<h1>Sign in</h1><input id="u" type="text" placeholder="Username"><input id="pw" type="password"><button id="go">Sign in</button>';
const fake = (script, body = FORM) => ({ 'index.html': page(body, script) });

test('a username + password form whose check is made in the page is a fake login', () => {
    assert.deepEqual(ids(fake("go.onclick=function(){ if (u.value==='admin' && pw.value==='1234') { show(); } };")), [HONESTY_IDS.FAKE_LOGIN]);
    assert.ok(ids(APPS.fake_login.files).includes(HONESTY_IDS.FAKE_LOGIN));
});

test('other ways of faking a sign-in: users with passwords, a stored password, a comparison of the password box, a page that calls it simulated', () => {
    const variants = [
        "var users=[{name:'a',password:'x'}]; function login(){ return users.find(function(u){return u.password===pw.value}); }",
        "function signIn(){ localStorage.setItem('account', JSON.stringify({email:u.value, password:pw.value})); }",
        "go.onclick=function(){ if (document.getElementById('pw').value === secret) show(); }",
        "var msg = 'Simulated login for the demo'; go.onclick=function(){ setTimeout(show, 800); }",
        "if (loginPassword !== stored.pass) { fail(); }",
    ];
    for (const script of variants) assert.ok(ids(fake(script)).includes(HONESTY_IDS.FAKE_LOGIN), script);
});

test('what is NOT a fake login: passed, passengers, compass, currentUser = null, register, username, entrar, a demo comment, a lock with no username, a real vibe.auth screen', () => {
    const no = (script, body) => assert.ok(!ids(fake(script, body)).includes(HONESTY_IDS.FAKE_LOGIN), script + body);
    no("let passed = score > 3; if (passed === true) win(); let compass = 0; if (compass === 0) {} trips.filter(t => t.passengers > 1);");
    no("let currentUser = null; currentUser = 0; currentUser = 'X';");
    no('', '<h1>Cash register</h1><label>Username</label><input type="text"><button>Register</button><button>Entrar</button>');
    no("// Demo data only (no account needed)\n// if (password === 'x') login", FORM);
    no("if (pp.value === parentPassword) unlock();", '<h1>Parent lock</h1><input type="password" id="pp"><button>Unlock</button>');
    no("if (password !== confirmPassword) msg('no');", '<input type="password" id="a"><input type="password" id="b">');
    no("async function boot(){ currentUser = await vibe.auth.getUser(); if (password === 'x') {} }", FORM + '<script src="vibe.js"></script>');
    no("go.onclick=function(){ alert('Admin login is not available in this demo'); }");
    no("// simulate login\n// fake sign in", FORM);
});

test('every ordinary app in the corpus is free of a fake-login finding, apart from the one that really fakes it', () => {
    for (const [name, a] of Object.entries(APPS)) assert.equal(ids(a.files).includes(HONESTY_IDS.FAKE_LOGIN), name === 'fake_login', name);
    for (const [name, html] of Object.entries(REAL)) assert.ok(!ids({ 'index.html': html }).includes(HONESTY_IDS.FAKE_LOGIN), name);
});

// ---------- mock data as the database
test('a hard-coded list of users, orders or posts is a mock database', () => {
    const files = { 'index.html': page('<ul id="l"></ul>', "const orders = [{id:1,item:'tea',who:'Ana'},{id:2,item:'cake',who:'Bo'},{id:3,item:'pie',who:'Cy'}]; orders.forEach(function(o){ l.innerHTML += '<li>'+o.item+'</li>'; });") };
    assert.deepEqual(ids(files), [HONESTY_IDS.MOCK_DB]);
});

test('a sample-data comment or name makes any list of three records a mock database; the word "placeholder" in an attribute does not', () => {
    assert.deepEqual(ids({ 'index.html': page('', "// sample data\nconst rows = [{a:1,b:2},{a:3,b:4},{a:5,b:6}];") }), [HONESTY_IDS.MOCK_DB]);
    assert.deepEqual(ids({ 'index.html': page('', "const mockUsers = [{n:'a'},{n:'b'}];") }), [HONESTY_IDS.MOCK_DB]);
    assert.deepEqual(ids({ 'index.html': page('<input placeholder="Search" type="search">', "const recipes = [{name:'Pasta',time:20},{name:'Salad',time:10},{name:'Soup',time:35}];") }), []);
});

test('a catalogue, a state array, a short list, a model chat transcript and a two-player array are not mock databases', () => {
    const files = { 'index.html': page('', "const products = [{id:1,name:'a',price:3},{id:2,name:'b',price:4},{id:3,name:'c',price:5}]; let orders = []; const levels=[{w:1},{w:2}]; const messages=[{role:'system',content:'x'},{role:'user',content:'y'}]; const players=[{name:'X'},{name:'O'}];") };
    assert.deepEqual(ids(files), []);
});

test('findings come in a fixed order and the fix-pass texts never repeat app content', () => {
    const files = { 'index.html': page('<input type="email" id="e"><input type="password" id="p"><button>Sign in</button>', "if(p.value==='hunter2'){} const users=[{e:'secret@example.com',password:'hunter2'},{e:'b',password:'c'}]; localStorage.setItem('users', JSON.stringify(users));") };
    const f = backendFindings(files, ON);
    assert.deepEqual(f.map((x) => x.id), [HONESTY_IDS.FAKE_LOGIN, HONESTY_IDS.LOCAL_DB, HONESTY_IDS.MOCK_DB]);
    const texts = findingProblems(f);
    assert.equal(texts.length, 3);
    for (const t of texts) { assert.ok(!/hunter2|secret@example/.test(t)); assert.match(t, /vibe\.(auth|db)|sign-in screen/); }
    assert.deepEqual(findingProblems(undefined), []);
    assert.deepEqual(actionable(f, { platform: false }).map((x) => x.id), [HONESTY_IDS.FAKE_LOGIN]);
});

test('odd input never throws', () => {
    for (const files of [null, undefined, {}, { 'index.html': 12 }, { 'index.html': '[' }, { 'index.html': 'const users = [{' }, { 'index.html': 'x'.repeat(200000) }]) assert.doesNotThrow(() => backendFindings(files, ON));
});

// ---------- speed: crafted input must not block the worker
test('crafted input of 1 MB takes under 100 ms (skipped above the size cap), and just under the cap stays fast', () => {
    const rep = (unit, bytes) => unit.repeat(Math.ceil(bytes / unit.length));
    const html = (js) => `<!doctype html><html><body><input type="email"><input type="password"><script>${js}</script></body></html>`;
    for (const unit of ['pass', 'const a=[', 'const users=[{', "localStorage.setItem('x", "'\"", '//', 'const a1=localStorage;', '<input ', '<input type=password id=a>', '/*', '<!--', 'password===']) {
        let t = Date.now();
        assert.deepEqual(backendFindings({ 'index.html': html(rep(unit, 1_000_000)) }, ON), [], unit);
        assert.ok(Date.now() - t < 100, `1 MB of ${unit}: ${Date.now() - t} ms`);
        t = Date.now();
        backendFindings({ 'index.html': html(rep(unit, MAX_SCAN_CHARS - 2000)) }, ON);
        assert.ok(Date.now() - t < 500, `${MAX_SCAN_CHARS - 2000} chars of ${unit}: ${Date.now() - t} ms`);
    }
    // the size is the whole app: ten files of 100 KB are skipped too
    const many = {}; for (let i = 0; i < 10; i++) many[`f${i}.js`] = "localStorage.setItem('orders','[]');" + ' '.repeat(100_000);
    assert.deepEqual(backendFindings(many, ON), []);
});

// ---------- the plan
const needsLoginPrompt = 'Todo list with login where my tasks are saved to my account';
const DRAFT_FAKE = { 'index.html': page('<input id="u" type="text" placeholder="Username"><input id="pw" type="password"><button>Log in</button><ul id="l"></ul>', "if(u.value==='a' && pw.value==='1234'){localStorage.setItem('tasks','[]')}") };
const block = (p, c) => `<file path="${p}">\n${c}\n</file>`;
const reply = (files) => ({ text: Object.entries(files).map(([p, c]) => block(p, c)).join('\n'), costUsd: 0 });
async function build(prompt, drafts, { honesty = 'act', vibeOn = true, models = ['m1'] } = {}) {
    const plan = planForBuild({ kind: 'generate', prompt, vibeOn, honesty });
    const seen = [];
    let i = 0;
    const llm = { isOpen: () => false, chat: async ({ messages }) => { seen.push(messages.at(-1).content); const d = drafts[Math.min(i++, drafts.length - 1)]; if (d instanceof Error) throw d; return typeof d === 'string' ? { text: d, costUsd: 0 } : reply(d); } };
    const r = await generateApp({ prompt, kind: 'generate', llm: plan.llm(llm), models, rules: 'RULES' + plan.rules(), check: async (files) => plan.check(files, staticChecks(files, { vibe: vibeOn })) });
    return { r, seen, fin: r.ok ? plan.finish(r.files) : null, calls: i };
}
const REAL_FILES = { 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA.replace('public_read', 'owner') };

test('act: a request for accounts whose draft fakes them gets one fix pass naming the problem, then ships honestly as device only', async () => {
    const { r, seen, fin } = await build(needsLoginPrompt, [DRAFT_FAKE, DRAFT_FAKE]);
    assert.equal(r.ok, true);
    assert.equal(r.fixes, 1);
    assert.match(seen[1], /sign-in screen that does not check anything real/);
    assert.equal(fin.record.mode, 'device_only');
    assert.equal(fin.record.honesty, 'act');
    assert.deepEqual(fin.record.findings, [HONESTY_IDS.FAKE_LOGIN, HONESTY_IDS.LOCAL_DB]);
    assert.deepEqual(fin.notes, [{ code: 'device', text: NOTICE.en.device }]);
    assert.match(fin.files['index.html'], /Data stays on this phone/);
});

test('act: the model fixes it in the fix pass -> real backend, no banner', async () => {
    const { r, fin } = await build(needsLoginPrompt, [DRAFT_FAKE, REAL_FILES]);
    assert.equal(r.ok, true);
    assert.equal(fin.record.mode, 'platform');
    assert.equal(fin.record.usesPlatform, true);
    assert.deepEqual(fin.notes, []);
    assert.ok(!fin.files['index.html'].includes('Data stays on this phone'));
});

test('act: a request that did not ask for accounts is never sent back and never labelled, whatever the detectors see (they are recorded)', async () => {
    for (const prompt of ['A quiz game with a score', 'A simple secret diary I unlock with a password']) {
        assert.equal(analyzeNeeds(prompt).backend, false);
        const { r, fin, calls } = await build(prompt, [DRAFT_FAKE]);
        assert.equal(r.fixes, 0, prompt);
        assert.equal(calls, 1);
        assert.equal(fin.record.mode, 'none');
        assert.deepEqual(fin.notes, []);
        assert.equal(fin.files['index.html'], DRAFT_FAKE['index.html']);
        assert.deepEqual(fin.record.findings, [HONESTY_IDS.FAKE_LOGIN, HONESTY_IDS.LOCAL_DB]);
        assert.equal(fin.record.honesty, 'act');
    }
});

test('report: findings are recorded for every build and nothing else changes (no fix pass, no label, no rules)', async () => {
    const asked = await build(needsLoginPrompt, [DRAFT_FAKE], { honesty: 'report' });
    assert.deepEqual(asked.fin.record.findings, [HONESTY_IDS.FAKE_LOGIN, HONESTY_IDS.LOCAL_DB]);
    assert.equal(asked.fin.record.honesty, 'report');
    const off = await build(needsLoginPrompt, [DRAFT_FAKE], { honesty: false });
    // the only difference from "off" is the record; the files and notes are the same (the missing-backend gate still works as it does without the flag)
    assert.equal(asked.r.fixes, off.r.fixes);
    assert.deepEqual(asked.fin.files, off.fin.files);
    assert.deepEqual(asked.fin.notes, off.fin.notes);
    assert.equal(planForBuild({ kind: 'generate', prompt: needsLoginPrompt, vibeOn: true, honesty: 'report' }).rules(), planForBuild({ kind: 'generate', prompt: needsLoginPrompt, vibeOn: true }).rules());
    assert.equal(analyzeNeeds('notes app, my notes available on all my devices').backend, false);
    const p = planForBuild({ kind: 'generate', prompt: 'notes app, my notes available on all my devices', vibeOn: true, honesty: 'report' });
    assert.equal(p.needs.backend, false); // the extended terms do not change what report mode does
});

test('off: nothing is detected and the record has no findings key', async () => {
    const { fin } = await build('A simple secret diary I unlock with a password', [DRAFT_FAKE], { honesty: false });
    assert.equal(fin.record.findings, undefined);
    assert.equal(fin.record.honesty, undefined);
});

test('act: edits are not checked and an app on the real backend is untouched', async () => {
    const edit = createCapabilityPlan('add a dark mode', { vibeOn: true, kind: 'tweak', existing: DRAFT_FAKE, honesty: 'act' });
    assert.equal(await edit.check(DRAFT_FAKE, OK), OK);
    const plan = createCapabilityPlan(needsLoginPrompt, { vibeOn: true, honesty: 'act' });
    assert.equal(await plan.check(REAL_FILES, OK), OK);
    const fin = plan.finish(REAL_FILES);
    assert.equal(fin.record.mode, 'platform');
    assert.equal(fin.record.findings, undefined);
});

// ---------- the benign corpus: no fix pass and no banner on ordinary apps, whatever the prompt said or missed
test('benign apps (the corpus) are never sent back and never labelled for a request that did not ask for accounts', async () => {
    const benign = [...Object.entries(APPS).filter(([n]) => !['good_vibe', 'cache_plus_db', 'auth_only', 'good_split', 'fake_login', 'mock_board', 'local_db'].includes(n)).map(([n, a]) => [n, a.files]), ...Object.entries(REAL).map(([n, h]) => [n, { 'index.html': h }])];
    assert.ok(benign.length >= 28);
    for (const [name, files] of benign) {
        const plan = createCapabilityPlan('A small app', { vibeOn: true, honesty: 'act' });
        const llm = plan.llm({ chat: async () => ({}) }); await llm.chat({ model: 'm' });
        assert.equal(await plan.check(files, OK), OK, name);
        const fin = plan.finish(files);
        assert.deepEqual(fin.notes, [], name);
        assert.ok(!(fin.files['index.html'] || '').includes('data-vb-note'), name);
    }
});

// ---------- M2: the first draft is never lost
const pretend = [DRAFT_FAKE];
test('a failed fix pass never loses the working first draft: provider error, prose, no files, broken JS, a much smaller app', async () => {
    const cases = {
        'provider error': new Error('503 upstream'),
        'prose reply': 'Sorry, I cannot do that.',
        'no file blocks': 'here is some text without files',
        'broken JS': { 'index.html': page('<p>x</p>', 'function ( {') },
        'tiny replacement': { 'index.html': page('<p>x</p>').slice(0, 260) },
    };
    for (const [name, second] of Object.entries(cases)) {
        const { r, fin } = await build(needsLoginPrompt, [DRAFT_FAKE, second]);
        assert.equal(r.ok, true, name);
        assert.equal(r.kept, 'first_draft', name);
        assert.equal(r.files['index.html'], DRAFT_FAKE['index.html'], name);
        assert.equal(fin.record.mode, 'device_only', name);
        assert.deepEqual(fin.notes.map((n) => n.code), ['device'], name);
    }
});

test('with two models in the chain a failed fix pass on the first still ships its draft (no more calls spent)', async () => {
    const { r, calls } = await build(needsLoginPrompt, [DRAFT_FAKE, new Error('503'), DRAFT_FAKE], { models: ['m1', 'm2'] });
    assert.equal(r.ok, true);
    assert.equal(r.model, 'm1');
    assert.equal(calls, 2);
});

test('a hard problem (a leaking table, a stray vibe call) is still not shipped from the first draft', async () => {
    const leak = { 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA.replace('public_read', 'authenticated') };
    const { r } = await build(needsLoginPrompt, [leak, new Error('503')], { honesty: 'act' });
    assert.equal(r.ok, false);
    const stray = { 'index.html': page('<p>x</p>', 'vibe.ai.ask("x");') };
    const b = await build(needsLoginPrompt, [stray, 'nothing'], { honesty: 'act' });
    assert.equal(b.r.ok, false);
});

test('without the flag the same safety holds for a draft that ignores the backend: the fix pass failing ships the first draft, labelled', async () => {
    const local = { 'index.html': page('<ul id="l"></ul>', "localStorage.setItem('tasks','[]')") };
    const { r, fin } = await build(needsLoginPrompt, [local, new Error('503')], { honesty: false });
    assert.equal(r.ok, true);
    assert.equal(r.kept, 'first_draft');
    assert.equal(fin.record.mode, 'device_only');
});

test('a draft that carries a secret is not kept as the fallback (the safety scan still decides)', async () => {
    const plan = planForBuild({ kind: 'generate', prompt: needsLoginPrompt, vibeOn: true, honesty: 'act' });
    const llm = plan.llm({ isOpen: () => false, chat: async ({ messages }) => (messages.length > 3 ? (() => { throw new Error('503'); })() : reply(DRAFT_FAKE)) });
    const r = await generateApp({ prompt: needsLoginPrompt, llm, models: ['m1'], rules: 'R', check: async (f) => plan.check(f, staticChecks(f, { vibe: true })), scan: async () => ({ ok: false, problems: ['secret'] }) });
    assert.equal(r.ok, false);
});

// ---------- M4: the banner is decided from the final files
test('a real vibe.auth app is never labelled "stays on this phone" and is recorded as using the platform, with or without a classification', () => {
    const authOnly = { 'index.html': page('<input type="email" id="e"><button>Sign in</button>', "currentUser = await vibe.auth.getUser(); vibe.auth.signIn(e.value);"), 'vibe.js': '/*sdk*/' };
    const plan = createCapabilityPlan(needsLoginPrompt, { vibeOn: true, honesty: 'act' });
    const fin = plan.finish(authOnly);
    assert.ok(!fin.files['index.html'].includes('data-vb-note'));
    assert.deepEqual(fin.notes, []);
    assert.equal(fin.record.mode, 'platform');
    assert.equal(fin.record.usesPlatform, true);
    assert.equal(fin.record.needsBackend, true);
    const un = createCapabilityPlan('a simple todo list', { vibeOn: true });
    const f2 = un.finish({ 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA });
    assert.equal(f2.record.mode, 'platform');
    assert.equal(f2.record.needsBackend, false);
    assert.equal(un.finish(TODO_LOCAL).record.mode, 'none');
    assert.equal(un.finish(TODO_LOCAL).record.usesPlatform, false);
});

// ---------- prompt terms (extended = only with BACKEND_HONESTY_CHECKS=true)
const BENIGN_PROMPTS = [
    'phone wallpaper changer: change phone wallpaper every hour', 'an app that tells me how to change phone settings step by step', 'a checklist for when I switch phone carriers',
    'tips for what to do if I lose my phone', 'cheat sheet for switching to a new phone', 'a calculator that works on both my devices and any screen size', 'a game I can play from another device',
    'my phone and laptop battery tracker', 'a guide: save it online as PDF, then print it', 'compare online storage providers', 'AI chat app that answers cooking questions', 'a chatbot app for customer FAQs',
    'a landing page that works on any device', 'a timer I can use on my phone or tablet', 'a leaderboard of the top 10 programming languages', 'a wall clock with a world map',
];
const FLIPS = [
    'notes app, my notes available on all my devices', 'save my workouts online so I can see them on any device', 'access my habits from another device', 'my reading list should be the same on my phone and my laptop',
    'save my notes to the cloud so I can open them later', 'todo app with accounts and sync', 'a high score table that all players share', 'a leaderboard where players compete globally',
    'family chore chart everyone in the house can update', 'recipe app where users can post their own recipes', 'a chat app',
];
test('the extended terms leave every benign prompt alone and pick up the realistic requests the base terms miss', () => {
    for (const p of BENIGN_PROMPTS) assert.equal(analyzeNeeds(p, { extended: true }).backend, false, p);
    for (const p of FLIPS) assert.equal(analyzeNeeds(p, { extended: true }).backend, true, p);
    assert.equal(analyzeNeeds('a high score table that all players share', { extended: true }).scope, 'public');
    assert.equal(analyzeNeeds('save my notes to the cloud so I can open them later', { extended: true }).scope, 'personal');
    assert.equal(deviceSyncIntent('works on both my devices. my notes are saved'), false); // a device phrase and a data phrase in different sentences are not the same request
});

test('the extended terms leave every hand-written case and the default behaviour unchanged', () => {
    for (const c of FIX.cases) {
        const base = analyzeNeeds(c.p);
        const ext = analyzeNeeds(c.p, { extended: true });
        if (base.backend) assert.equal(ext.backend, true, c.p);
        if (!c.backend) assert.equal(ext.backend, false, c.p);
        assert.deepEqual(analyzeNeeds(c.p, { extended: false }), base, c.p);
    }
    for (const p of BENIGN_PROMPTS) assert.deepEqual(analyzeNeeds(p, { extended: false }), analyzeNeeds(p), p);
});

// ---------- rules
test('the backend-first rules are appended only when enabled: off leaves the rules string identical', () => {
    const base = withVibeRules('BASE', true);
    assert.equal(withBackendFirstRules(base, false), base);
    assert.equal(withBackendFirstRules(base, undefined), base);
    const on = withBackendFirstRules(base, true);
    assert.ok(on.startsWith(base) && on.endsWith(BACKEND_FIRST_RULES) && on.includes(VIBE_RULES));
    for (const re of [/vibe\.auth/, /vibe\.db/, /vibe\.schema\.json/, /localStorage/, /Never fake it/, /hard-coded list of users/, /Never "authenticated"/, /overrides the advice to use localStorage/]) assert.match(BACKEND_FIRST_RULES, re);
    assert.ok(!/[^\x00-\x7f]/.test(BACKEND_FIRST_RULES), 'ASCII only');
});

test('the always-sent "use localStorage" line is rewritten with the flag and the model sees one story; it is unchanged otherwise', async () => {
    assert.ok(BUILD_RULES.includes('- Use localStorage to persist user data where it makes sense'));
    const rewritten = backendFirstBuildRules(BUILD_RULES);
    assert.ok(!rewritten.includes('persist user data where it makes sense'));
    assert.match(rewritten, /Real backend first/);
    assert.equal(rewritten.replace(/- Use localStorage only[^\n]*/, '- Use localStorage to persist user data where it makes sense'), BUILD_RULES); // only that line differs
    assert.equal(backendFirstBuildRules('nothing to change'), 'nothing to change');
    const sent = [];
    const llm = { isOpen: () => false, chat: async ({ messages }) => { sent.push(messages.map((m) => m.content).join('\n')); return reply({ 'index.html': page('<p>x</p>') }); } };
    await generateApp({ prompt: 'p', llm, models: ['m'], rules: 'R' });
    await generateApp({ prompt: 'p', llm, models: ['m'], rules: 'R', buildRules: rewritten });
    await generateApp({ prompt: 'p', kind: 'tweak', existing: { 'index.html': page('<p>y</p>') }, llm, models: ['m'], rules: 'R', buildRules: rewritten });
    assert.ok(sent[0].includes('persist user data where it makes sense'));
    assert.ok(!sent[1].includes('persist user data where it makes sense') && sent[1].includes('Real backend first'));
    assert.ok(!sent[2].includes('persist user data where it makes sense'));
});

test('staticChecks: the honesty option is off by default; with { requested } it adds the fix-pass texts, without a request nothing', () => {
    const files = { ...DRAFT_FAKE };
    assert.deepEqual(staticChecks(files, {}), staticChecks(files, { vibe: false, packs: false, honesty: false }));
    assert.equal(staticChecks(files, {}).ok, true);
    assert.equal(staticChecks(files, { honesty: { requested: false } }).ok, true);
    const r = staticChecks(files, { honesty: { requested: true } });
    assert.equal(r.ok, false);
    assert.deepEqual(r.problems, findingProblems(backendFindings(files, ON)));
});

// ---------- wiring and mutation guards
const SERVER = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
test('server.js takes the flags from the helpers (default off), skips the extra rules when the plan has its own block, and sends the notes and finding ids with the result', () => {
    assert.match(SERVER, /const HONESTY = honestyMode\(process\.env\);/);
    assert.match(SERVER, /const BACKEND_FIRST_ON = backendFirstOn\(process\.env\) && VIBE_ON;/);
    assert.match(SERVER, /honesty: HONESTY === 'off' \? false : HONESTY/);
    assert.match(SERVER, /withBackendFirstRules\(withHooksRules\(withVibeRules\(CLAUDE_MD, VIBE_ON, \{ verify: VERIFY_ON \}\), PACK_ON\), BACKEND_FIRST_ON && !plan\?\.needs\.backend\)/);
    assert.match(SERVER, /buildRules: BACKEND_FIRST_ON && !\(plan\?\.needs\.backend && !plan\.requireBackend\) \? backendFirstBuildRules\(BUILD_RULES\) : undefined/);
    assert.ok(!/process\.env\.BACKEND_(HONESTY_CHECKS|FIRST_RULES)/.test(SERVER.replace(/honestyMode\(process\.env\)/, '')));
    assert.match(SERVER, /return \{ success: true,[^\n]*notes: fin\?\.notes/);
    assert.match(SERVER, /notes: result\.notes\?\.length \? result\.notes : undefined/);
    assert.match(SERVER, /findings: result\.capability\?\.findings/);
    assert.match(SERVER, /notes: data\.notes, findings: data\.findings/);
});

test('the notice text is HTML-escaped (a later edit with a quote, angle bracket or ampersand cannot break the page)', () => {
    const saved = NOTICE.en.device;
    try {
        NOTICE.en.device = '<b>"quoted" & more</b>';
        const html = noticeHtml(['device'], 'en');
        assert.ok(html.includes('&lt;b&gt;&quot;quoted&quot; &amp; more&lt;/b&gt;'));
        assert.ok(!html.includes('<b>'));
    } finally { NOTICE.en.device = saved; }
});
