import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    HONESTY_IDS, honestyChecksOn, backendFirstOn, backendFindings, findingProblems, BACKEND_FIRST_RULES, withBackendFirstRules,
} from '../lib/backendhonesty.js';
import { analyzeNeeds, createCapabilityPlan, planForBuild, REFERENCE_HTML, REFERENCE_SCHEMA, NOTICE } from '../lib/capabilities.js';
import { staticChecks } from '../lib/checks.js';
import { generateApp } from '../lib/generate.js';
import { withVibeRules, VIBE_RULES } from '../lib/vibe.js';

const FIX = JSON.parse(fs.readFileSync(new URL('./fixtures/capability-prompts.json', import.meta.url), 'utf8'));
const PAD = '<!--' + 'x'.repeat(220) + '-->';
const page = (body, script = '') => `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>t</title></head><body>${body}${PAD}<script>${script}</script></body></html>`;
const ON = { enabled: true, requested: true };

// ---------- flags
test('both flags are off unless the value is exactly "true"', () => {
    for (const v of [undefined, '', '1', 'TRUE', 'yes', 'on', 'false']) {
        assert.equal(honestyChecksOn({ BACKEND_HONESTY_CHECKS: v }), false, String(v));
        assert.equal(backendFirstOn({ BACKEND_FIRST_RULES: v }), false, String(v));
    }
    assert.equal(honestyChecksOn({}), false);
    assert.equal(backendFirstOn(undefined), false);
    assert.equal(honestyChecksOn({ BACKEND_HONESTY_CHECKS: 'true' }), true);
    assert.equal(backendFirstOn({ BACKEND_FIRST_RULES: 'true' }), true);
});

test('the ids are stable strings', () => {
    assert.deepEqual({ ...HONESTY_IDS }, {
        LOCAL_DB: 'backend.localstorage_as_database', FAKE_LOGIN: 'backend.fake_login', MOCK_DB: 'backend.mock_data_as_database',
    });
    assert.throws(() => { 'use strict'; HONESTY_IDS.LOCAL_DB = 'x'; });
});

// ---------- localStorage as the database
const TODO_LOCAL = { 'index.html': page('<ul id="l"></ul><button id="a">Add</button>', "var tasks = JSON.parse(localStorage.getItem('tasks') || '[]'); function save(){ localStorage.setItem('tasks', JSON.stringify(tasks)); }") };

test('records kept only in localStorage are reported when persistence across people or devices was requested', () => {
    const f = backendFindings(TODO_LOCAL, ON);
    assert.deepEqual(f.map((x) => x.id), [HONESTY_IDS.LOCAL_DB]);
    assert.equal(f[0].file, 'index.html');
    assert.deepEqual(Object.keys(f[0]).sort(), ['file', 'id']);
});

test('the same app is fine when nothing was requested, and when the flag is off', () => {
    assert.deepEqual(backendFindings(TODO_LOCAL, { enabled: true, requested: false }), []);
    assert.deepEqual(backendFindings(TODO_LOCAL, { enabled: false, requested: true }), []);
    assert.deepEqual(backendFindings(TODO_LOCAL, { requested: true }), []);
    assert.deepEqual(backendFindings(TODO_LOCAL), []);
});

test('preferences and drafts in localStorage are not records', () => {
    const files = { 'index.html': page('<button id="t">Theme</button>', "localStorage.setItem('theme', 'dark'); localStorage.setItem('lang','es'); const K='draft_text'; localStorage.setItem(K, ta.value);") };
    assert.deepEqual(backendFindings(files, ON), []);
});

test('storage reached through an alias, a constant key or bracket assignment is still seen', () => {
    assert.equal(backendFindings({ 'index.html': page('', "const db = window.localStorage; db.setItem('orders', '[]');") }, ON)[0]?.id, HONESTY_IDS.LOCAL_DB);
    assert.equal(backendFindings({ 'index.html': page('', "const KEY = 'notes'; localStorage.setItem(KEY, JSON.stringify(n));") }, ON)[0]?.id, HONESTY_IDS.LOCAL_DB);
    assert.equal(backendFindings({ 'index.html': page('', "localStorage['posts'] = JSON.stringify(p);") }, ON)[0]?.id, HONESTY_IDS.LOCAL_DB);
    assert.equal(backendFindings({ 'app.js': "indexedDB.open('db', 1);", 'index.html': page('') }, ON)[0]?.id, HONESTY_IDS.LOCAL_DB);
});

test('an app on the platform backend is never reported', () => {
    const real = { 'index.html': REFERENCE_HTML + "<script>localStorage.setItem('tasks','[]'); const users=[{a:1,b:2},{a:3,b:4}];</script>", 'vibe.schema.json': REFERENCE_SCHEMA };
    assert.deepEqual(backendFindings(real, ON), []);
});

// ---------- fake login
const FAKE_LOGIN = { 'index.html': page('<h1>Sign in</h1><input id="u" type="text" placeholder="Username"><input id="p" type="password"><button id="go">Sign in</button>', "document.getElementById('go').onclick=function(){ var user=document.getElementById('u').value, pass=document.getElementById('p').value; if (user==='admin' && pass==='1234') { localStorage.setItem('loggedIn','1'); show(); } };") };

test('a sign-in screen that compares a password in the page is a fake login, with or without a request', () => {
    assert.deepEqual(backendFindings(FAKE_LOGIN, ON).map((x) => x.id), [HONESTY_IDS.FAKE_LOGIN]);
    assert.deepEqual(backendFindings(FAKE_LOGIN, { enabled: true, requested: false }).map((x) => x.id), [HONESTY_IDS.FAKE_LOGIN]);
});

test('other ways of faking a sign-in: a users array with passwords, a stored password, a logged-in flag, a simulated delay', () => {
    const variants = [
        "var users=[{name:'a',password:'x'}]; function login(){ return users.find(function(u){return u.password===pw.value}); }",
        "function signIn(){ localStorage.setItem('account', JSON.stringify({email:e.value, password:pw.value})); }",
        "function doLogin(){ currentUser = { name: n.value }; localStorage.setItem('currentUser', JSON.stringify(currentUser)); }",
        "// simulate login for the demo\nfunction login(){ setTimeout(function(){ show(); }, 800); }",
    ];
    for (const script of variants) {
        const files = { 'index.html': page('<h1>Log in</h1><input type="email" id="e"><input type="password" id="pw"><button>Log in</button>', script) };
        assert.deepEqual(backendFindings(files, ON).filter((x) => x.id === HONESTY_IDS.FAKE_LOGIN).length, 1, script);
    }
});

test('a PIN lock, a text that says "sign in", a real vibe.auth screen and a page with no credentials are not fake logins', () => {
    assert.deepEqual(backendFindings({ 'index.html': page('<h1>Enter PIN</h1><input type="password" id="pin"><button id="ok">Unlock</button>', "ok.onclick=function(){ if(pin.value===savedPin) unlock(); }") }, ON).filter((x) => x.id === HONESTY_IDS.FAKE_LOGIN), []);
    assert.deepEqual(backendFindings({ 'index.html': page('<p>Please sign in to the gym front desk.</p><button>Start timer</button>', 'var n=0;') }, ON), []);
    assert.deepEqual(backendFindings({ 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA }, ON), []);
    const authOnly = { 'index.html': page('<input type="email" id="e"><input type="password" id="p"><button>Sign in</button>', "vibe.auth.signIn(e.value);") };
    // vibe.auth without vibe.db and a schema is not the platform backend, but it is not a pretend sign-in either: the existing checks handle it
    assert.deepEqual(backendFindings(authOnly, ON).filter((x) => x.id === HONESTY_IDS.FAKE_LOGIN).map((x) => x.id).length, 0);
});

// ---------- mock data as the database
test('a hard-coded list of users, orders or posts is a mock database when shared data was requested', () => {
    const files = { 'index.html': page('<ul id="l"></ul>', "const orders = [{id:1,item:'tea',who:'Ana'},{id:2,item:'cake',who:'Bo'},{id:3,item:'pie',who:'Cy'}]; orders.forEach(function(o){ l.innerHTML += '<li>'+o.item+'</li>'; });") };
    assert.deepEqual(backendFindings(files, ON).map((x) => x.id), [HONESTY_IDS.MOCK_DB]);
    assert.deepEqual(backendFindings(files, { enabled: true, requested: false }), []);
});

test('a sample-data comment or name makes any list of three records a mock database', () => {
    const files = { 'index.html': page('', "// sample data\nconst rows = [{a:1,b:2},{a:3,b:4},{a:5,b:6}];") };
    assert.deepEqual(backendFindings(files, ON).map((x) => x.id), [HONESTY_IDS.MOCK_DB]);
    assert.deepEqual(backendFindings({ 'index.html': page('', "const mockUsers = [{n:'a'},{n:'b'}];") }, ON).map((x) => x.id), [HONESTY_IDS.MOCK_DB]);
});

test('a product catalogue, a state array and a short list are not mock databases', () => {
    const files = { 'index.html': page('', "const products = [{id:1,name:'a',price:3},{id:2,name:'b',price:4},{id:3,name:'c',price:5}]; let orders = []; const levels=[{w:1},{w:2}];") };
    assert.deepEqual(backendFindings(files, ON), []);
});

test('findings come in a fixed order and the fix-pass texts never repeat app content', () => {
    const files = { 'index.html': page('<input type="password" id="p"><button>Sign in</button>', "if(p.value==='hunter2'){} const users=[{e:'secret@example.com',password:'hunter2'},{e:'b',password:'c'}]; localStorage.setItem('users', JSON.stringify(users));") };
    const f = backendFindings(files, ON);
    assert.deepEqual(f.map((x) => x.id), [HONESTY_IDS.FAKE_LOGIN, HONESTY_IDS.LOCAL_DB, HONESTY_IDS.MOCK_DB]);
    const texts = findingProblems(f);
    assert.equal(texts.length, 3);
    for (const t of texts) { assert.ok(!/hunter2|secret@example/.test(t)); assert.match(t, /vibe\.(auth|db)|sign-in screen/); }
    assert.deepEqual(findingProblems([{ id: 'unknown' }, null].filter(Boolean)), []);
    assert.deepEqual(findingProblems(undefined), []);
});

test('odd input never throws', () => {
    for (const files of [null, undefined, {}, { 'index.html': 12 }, { 'index.html': '[' }, { 'index.html': 'const users = [{' }, { 'index.html': "x".repeat(200000) }]) {
        assert.doesNotThrow(() => backendFindings(files, ON));
    }
});

// ---------- the plan
const needsLoginPrompt = 'Todo list with login where my tasks are saved to my account';
const DRAFT_FAKE = { 'index.html': page('<input id="u" type="text"><input id="p" type="password"><button>Log in</button><ul id="l"></ul>', "if(p.value==='1234'){localStorage.setItem('tasks','[]')}") };

test('plan with the flag on: a pretend backend gets one fix pass naming the problem, then ships honestly as device only', async () => {
    const plan = createCapabilityPlan(needsLoginPrompt, { vibeOn: true, honesty: true });
    const llm = plan.llm({ chat: async () => ({ text: '' }) });
    await llm.chat({ model: 'm' });
    const first = await plan.check(DRAFT_FAKE, { ok: true, hasApp: true, problems: [] });
    assert.equal(first.ok, false);
    assert.ok(first.problems.some((p) => /sign-in screen that does not check anything real/.test(p)));
    await llm.chat({ model: 'm' });
    const second = await plan.check(DRAFT_FAKE, { ok: true, hasApp: true, problems: [] });
    assert.equal(second.ok, true);
    const fin = plan.finish(DRAFT_FAKE);
    assert.equal(fin.record.mode, 'device_only');
    assert.deepEqual(fin.record.findings, [HONESTY_IDS.FAKE_LOGIN, HONESTY_IDS.LOCAL_DB]);
    assert.match(fin.files['index.html'], /Data stays on this phone/);
    assert.deepEqual(fin.notes.map((n) => n.code), ['device']);
    assert.equal(fin.notes[0].text, NOTICE.en.device);
});

test('plan with the flag on: a fake login in a request the prompt classifier did not flag is still caught and labelled', async () => {
    const prompt = 'A simple secret diary I unlock with a password';
    assert.equal(analyzeNeeds(prompt).backend, false); // the classifier does not see it
    const plan = createCapabilityPlan(prompt, { vibeOn: true, honesty: true });
    const llm = plan.llm({ chat: async () => ({ text: '' }) });
    await llm.chat({ model: 'm' });
    const first = await plan.check(DRAFT_FAKE, { ok: true, hasApp: true, problems: [] });
    assert.equal(first.ok, false);
    await llm.chat({ model: 'm' });
    assert.equal((await plan.check(DRAFT_FAKE, { ok: true, hasApp: true, problems: [] })).ok, true);
    const fin = plan.finish(DRAFT_FAKE);
    assert.equal(fin.record.mode, 'device_only');
    assert.deepEqual(fin.record.findings, [HONESTY_IDS.FAKE_LOGIN]);
    assert.match(fin.files['index.html'], /Data stays on this phone/);
});

test('plan with the flag off (or not given): exactly the behaviour without this module', async () => {
    const prompt = 'A simple secret diary I unlock with a password';
    for (const opts of [{ vibeOn: true }, { vibeOn: true, honesty: false }]) {
        const plan = createCapabilityPlan(prompt, opts);
        const llm = plan.llm({ chat: async () => ({ text: '' }) });
        await llm.chat({ model: 'm' });
        const base = { ok: true, hasApp: true, problems: [] };
        assert.equal(await plan.check(DRAFT_FAKE, base), base);
        const fin = plan.finish(DRAFT_FAKE);
        assert.equal(fin.record.mode, 'none');
        assert.equal(fin.record.findings, undefined);
        assert.ok(!fin.files['index.html'].includes('Data stays on this phone'));
        assert.equal(fin.files['index.html'], DRAFT_FAKE['index.html']);
        assert.deepEqual(fin.notes, []);
    }
});

test('plan with the flag on: edits are not checked and an app on the real backend is untouched', async () => {
    const edit = createCapabilityPlan('add a dark mode', { vibeOn: true, kind: 'tweak', existing: DRAFT_FAKE, honesty: true });
    const base = { ok: true, hasApp: true, problems: [] };
    assert.equal(await edit.check(DRAFT_FAKE, base), base);
    const real = { 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA.replace('public_read', 'owner') };
    const plan = createCapabilityPlan(needsLoginPrompt, { vibeOn: true, honesty: true });
    assert.equal(await plan.check(real, base), base);
    const fin = plan.finish(real);
    assert.equal(fin.record.mode, 'platform');
    assert.equal(fin.record.findings, undefined);
});

test('plan: with the flag off the creator-facing notes still carry the notice the page shows', () => {
    const plan = planForBuild({ kind: 'generate', prompt: 'Una app de gastos compartidos con amigos, con login', vibeOn: false });
    const fin = plan.finish({ 'index.html': page('<p>hola</p>') });
    assert.deepEqual(fin.notes.map((n) => n.code), ['device']);
    assert.equal(fin.notes[0].text, NOTICE.es.device);
    assert.match(fin.files['index.html'], /Los datos se quedan en este teléfono/);
});

// ---------- prompt terms for persistence across devices (only with the flag)
test('"on all my devices" style requests need the backend only when the flag asks for the extended terms', () => {
    const prompts = ['notes app, my notes available on all my devices', 'save my workouts online so I can see them on any device', 'my reading list should be the same on my phone and my laptop', 'access my habits from another device'];
    for (const p of prompts) {
        assert.equal(analyzeNeeds(p).backend, false, `default: ${p}`);
        const n = analyzeNeeds(p, { extended: true });
        assert.equal(n.backend, true, `extended: ${p}`);
        assert.equal(n.scope, 'personal', `scope: ${p}`);
    }
});

test('the extended terms leave every hand-written case unchanged', () => {
    for (const c of FIX.cases) assert.deepEqual(analyzeNeeds(c.p, { extended: true }), analyzeNeeds(c.p), c.p);
    for (const p of ['a quiz game', 'timer that works offline on my phone', 'a calculator for devices and gadgets prices', 'device inventory list']) assert.equal(analyzeNeeds(p, { extended: true }).backend, false, p);
});

test('without the option analyzeNeeds is exactly what it was', () => {
    for (const c of FIX.cases) assert.deepEqual(analyzeNeeds(c.p, { extended: false }), analyzeNeeds(c.p), c.p);
    for (const c of FIX.cases) {
        const a = createCapabilityPlan(c.p, { vibeOn: true });
        const b = createCapabilityPlan(c.p, { vibeOn: true, honesty: false });
        assert.equal(a.rules(), b.rules());
        assert.deepEqual(a.needs, b.needs);
    }
});

// ---------- rules
test('the backend-first rules are appended only when enabled: off leaves the rules string identical', () => {
    const base = withVibeRules('BASE', true);
    assert.equal(withBackendFirstRules(base, false), base);
    assert.equal(withBackendFirstRules(base, undefined), base);
    const on = withBackendFirstRules(base, true);
    assert.ok(on.startsWith(base));
    assert.ok(on.endsWith(BACKEND_FIRST_RULES));
    assert.ok(on.length > base.length);
    assert.ok(on.includes(VIBE_RULES));
});

test('the rules name the primitives, forbid the pretend versions and keep localStorage for settings', () => {
    for (const re of [/vibe\.auth/, /vibe\.db/, /vibe\.schema\.json/, /localStorage/, /Never fake it/, /hard-coded list of users/, /never "authenticated"|Never "authenticated"/i, /overrides the advice to use localStorage/]) assert.match(BACKEND_FIRST_RULES, re);
    assert.ok(!/[^\x00-\x7f]/.test(BACKEND_FIRST_RULES), 'ASCII only');
});

test('staticChecks: the honesty option is off by default and, when given, adds the fix-pass texts', () => {
    const files = { ...FAKE_LOGIN };
    assert.deepEqual(staticChecks(files, {}), staticChecks(files, { vibe: false, packs: false, honesty: false }));
    assert.equal(staticChecks(files, {}).ok, true);
    const r = staticChecks(files, { honesty: { requested: true } });
    assert.equal(r.ok, false);
    assert.equal(r.problems.length, 1);
    assert.deepEqual(r.problems, findingProblems(backendFindings(files, ON)));
    assert.equal(staticChecks(TODO_LOCAL, { honesty: { requested: false } }).ok, true);
    assert.equal(staticChecks(TODO_LOCAL, { honesty: { requested: true } }).ok, false);
});

// ---------- end to end through the generation loop (fake model, the real checks and plan, the way worker/server.js wires them)
const block = (p, c) => `<file path="${p}">\n${c}\n</file>`;
const reply = (files) => ({ text: Object.entries(files).map(([p, c]) => block(p, c)).join('\n'), costUsd: 0 });
async function build(prompt, drafts, { honesty = true, vibeOn = true } = {}) {
    const plan = planForBuild({ kind: 'generate', prompt, vibeOn, honesty });
    const seen = [];
    let i = 0;
    const llm = { isOpen: () => false, chat: async ({ messages }) => { seen.push(messages.at(-1).content); return reply(drafts[Math.min(i++, drafts.length - 1)]); } };
    const r = await generateApp({ prompt, kind: 'generate', llm: plan.llm(llm), models: ['m1'], rules: 'RULES' + plan.rules(), check: async (files) => plan.check(files, staticChecks(files, { vibe: vibeOn })) });
    return { r, seen, fin: r.ok ? plan.finish(r.files) : null };
}
const REAL = { 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA };

test('end to end, flag on: the model fakes the backend twice -> the build still succeeds, the app says so, the result carries the same words and the finding ids', async () => {
    const { r, seen, fin } = await build(needsLoginPrompt, [DRAFT_FAKE, DRAFT_FAKE]);
    assert.equal(r.ok, true);
    assert.equal(r.fixes, 1);
    assert.match(seen[1], /sign-in screen that does not check anything real/);
    assert.equal(fin.record.mode, 'device_only');
    assert.deepEqual(fin.record.findings, [HONESTY_IDS.FAKE_LOGIN, HONESTY_IDS.LOCAL_DB]);
    assert.deepEqual(fin.notes, [{ code: 'device', text: NOTICE.en.device }]);
    assert.match(fin.files['index.html'], /Data stays on this phone/);
});

test('end to end, flag on: the model fixes it in the fix pass -> real backend, no notice, no findings', async () => {
    const real = { ...REAL, 'vibe.schema.json': REFERENCE_SCHEMA.replace('public_read', 'owner') };
    const { r, fin } = await build(needsLoginPrompt, [DRAFT_FAKE, real]);
    assert.equal(r.ok, true);
    assert.equal(fin.record.mode, 'platform');
    assert.equal(fin.record.findings, undefined);
    assert.deepEqual(fin.notes, []);
    assert.ok(!fin.files['index.html'].includes('Data stays on this phone'));
});

test('end to end, flag off: the same fake app ships with no fix pass and no notice when the prompt check misses it (the gap the flag closes)', async () => {
    const prompt = 'A simple secret diary I unlock with a password';
    const off = await build(prompt, [DRAFT_FAKE], { honesty: false });
    assert.equal(off.r.fixes, 0);
    assert.equal(off.fin.record.mode, 'none');
    assert.deepEqual(off.fin.notes, []);
    const on = await build(prompt, [DRAFT_FAKE, DRAFT_FAKE], { honesty: true });
    assert.equal(on.r.fixes, 1);
    assert.equal(on.fin.record.mode, 'device_only');
    assert.deepEqual(on.fin.notes.map((n) => n.code), ['device']);
});

test('end to end: with the platform off a request for accounts is labelled device-only whether or not the flag is on; records on the phone are the honest fallback, so no fix pass', async () => {
    for (const honesty of [false, true]) {
        const { r, fin } = await build(needsLoginPrompt, [TODO_LOCAL], { honesty, vibeOn: false });
        assert.equal(r.ok, true);
        assert.equal(r.fixes, 0);
        assert.equal(fin.record.mode, 'device_only');
        assert.equal(fin.record.findings, undefined);
        assert.deepEqual(fin.notes.map((n) => n.code), ['device']);
        assert.match(fin.files['index.html'], /Data stays on this phone/);
    }
});

test('end to end: with the platform off a pretend sign-in is still sent back, and the fix text says to remove it (not to use vibe.auth)', async () => {
    const clean = { 'index.html': page('<h1>My tasks</h1><ul id="l"></ul><button>Add</button>', "var t=JSON.parse(localStorage.getItem('tasks')||'[]');") };
    const { r, seen, fin } = await build(needsLoginPrompt, [DRAFT_FAKE, clean], { honesty: true, vibeOn: false });
    assert.equal(r.ok, true);
    assert.equal(r.fixes, 1);
    assert.match(seen[1], /remove the sign-in screen and every pretend account/);
    assert.ok(!/use vibe\.auth/.test(seen[1]));
    assert.equal(fin.record.mode, 'device_only');
    assert.equal(fin.record.findings, undefined);
});

test('the overview scope (someone must read other people\'s private rows) never asks for the backend either', async () => {
    const prompt = 'Shop with customer accounts where I see every customer order';
    assert.equal(analyzeNeeds(prompt).scope, 'overview');
    const { r, fin } = await build(prompt, [TODO_LOCAL], { honesty: true, vibeOn: true });
    assert.equal(r.fixes, 0);
    assert.equal(fin.record.mode, 'device_only');
});

test('server.js takes both flags from the helpers (default off) and has no other way to turn them on', () => {
    const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
    assert.match(src, /const HONESTY_ON = honestyChecksOn\(process\.env\);/);
    assert.match(src, /const BACKEND_FIRST_ON = backendFirstOn\(process\.env\) && VIBE_ON;/);
    assert.match(src, /honesty: HONESTY_ON/);
    assert.match(src, /withBackendFirstRules\(withHooksRules\(withVibeRules\(CLAUDE_MD, VIBE_ON, \{ verify: VERIFY_ON \}\), PACK_ON\), BACKEND_FIRST_ON\)/);
    assert.equal((src.match(/BACKEND_HONESTY_CHECKS|BACKEND_FIRST_RULES/g) || []).length <= 4, true); // only the comment lines name them
    assert.ok(!/process\.env\.BACKEND_(HONESTY_CHECKS|FIRST_RULES)/.test(src));
});
