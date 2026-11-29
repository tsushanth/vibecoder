import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generateApp } from '../lib/generate.js';
import { fullChecks } from '../lib/browsercheck.js';
import { staticChecks } from '../lib/checks.js';
import { loadVibeSdk, injectSdk, withVibeRules, VIBE_RULES } from '../lib/vibe.js';
import { summarizeSmoke, COUNTER_SCRIPT, blankFailsBuild, settledStats, BLANK_SETTLE_MS } from '../lib/smoke.js';
import {
    analyzeNeeds, detectLang, createCapabilityPlan, injectNotice, noticeHtml, usesPlatformBackend, backendRequiredRules, unsupportedRules,
    NOTICE, LANGS, NOTICE_MARK, REFERENCE_HTML, REFERENCE_SCHEMA, BACKEND_MISSING_PROBLEM, DEVICE_ONLY_RULES, schemaLeakProblems, sanitizeSchema, planForBuild, usesAnyVibe, DEVICE_CALLS_PROBLEM,
} from '../lib/capabilities.js';

const FIX = JSON.parse(fs.readFileSync(new URL('./fixtures/capability-prompts.json', import.meta.url), 'utf8'));
const block = (p, c) => `<file path="${p}">\n${c}\n</file>`;
const LOCAL_APP = `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>t</title></head><body><h1>Board</h1><input id="t"><button id="a">Add</button><ul id="l"></ul><!--${'x'.repeat(220)}--><script>document.getElementById('a').onclick=function(){var li=document.createElement('li');li.textContent=document.getElementById('t').value;document.getElementById('l').appendChild(li);localStorage.setItem('k','1');};</script></body></html>`;
const BACKEND_FILES = { 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA };

// ---------- classification
test('analyzeNeeds matches every hand-written case: backend, push, messaging and language', () => {
    for (const c of FIX.cases) {
        const n = analyzeNeeds(c.p);
        assert.equal(n.backend, !!c.backend, `backend for: ${c.p}`);
        assert.equal(n.scope, c.scope, `scope for: ${c.p}`);
        assert.equal(n.push, !!c.push, `push for: ${c.p}`);
        assert.equal(n.messaging, !!c.messaging, `messaging for: ${c.p}`);
        if (c.lang) assert.equal(n.lang, c.lang, `lang for: ${c.p}`);
    }
});

test('an explicit "no" to accounts or the cloud wins over a sharing word', () => {
    assert.equal(analyzeNeeds('Shared shopping list, offline only, no account').backend, false);
    assert.equal(analyzeNeeds('Lista compartida pero sin cuenta y sin internet').backend, false);
    assert.equal(analyzeNeeds('Todo app with login').backend, true);
    assert.deepEqual(analyzeNeeds('Todo app with login').unsupported, []);
});

test('empty or odd input never throws', () => {
    for (const v of ['', null, undefined, 12, {}, 'x'.repeat(100000), '\u0000\ud800']) assert.doesNotThrow(() => analyzeNeeds(v));
    assert.equal(analyzeNeeds('').backend, false);
});

test('detectLang separates the scripts and the Latin-script languages', () => {
    assert.equal(detectLang('يرجى بناء تطبيق'), 'ar');
    assert.equal(detectLang('برنامه‌ای برای ثبت چک'), 'fa');
    assert.equal(detectLang('एक ऐप बनाओ'), 'hi');
    assert.equal(detectLang('Build me a todo app'), 'en');
    assert.equal(detectLang(''), 'en');
});

// ---------- notice
test('the notice exists for every language and every kind, and marks right-to-left languages', () => {
    for (const lang of LANGS) {
        for (const kind of ['device', 'push', 'messaging', 'public', 'ownonly']) assert.ok(NOTICE[lang]?.[kind]?.length > 8, `${lang}.${kind}`);
        const html = noticeHtml(['device'], lang);
        assert.match(html, new RegExp(`dir="${lang === 'ar' || lang === 'fa' ? 'rtl' : 'ltr'}"`));
        assert.ok(html.includes(NOTICE_MARK));
    }
    assert.match(NOTICE.es.device, /Los datos se quedan en este teléfono/);
    assert.match(NOTICE.en.device, /Data stays on this phone/);
});

test('injectNotice goes right after <body>, is idempotent, escapes, and leaves other files alone', () => {
    const files = { 'index.html': LOCAL_APP, 'a.js': '1' };
    const once = injectNotice(files, ['device', 'push'], 'es');
    assert.match(once['index.html'], /<body[^>]*><div data-vb-note="local"/);
    assert.equal(once['a.js'], '1');
    assert.equal(injectNotice(once, ['device'], 'es')['index.html'], once['index.html']);
    assert.equal(injectNotice(files, [], 'es'), files);
    const noBody = injectNotice({ 'index.html': '<h1>hi</h1>' }, ['device'], 'xx');
    assert.ok(noBody['index.html'].startsWith('<div data-vb-note'));
    assert.match(noBody['index.html'], /lang="en"/); // unknown language falls back to English
    assert.equal(staticChecks(once).ok, true, JSON.stringify(staticChecks(once).problems));
});

// ---------- the reference pattern the model is shown
test('the reference app passes the real static checks with the platform on, and counts as using the backend', () => {
    const r = staticChecks(BACKEND_FILES, { vibe: true });
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    assert.equal(usesPlatformBackend(BACKEND_FILES), true);
    assert.equal(usesPlatformBackend({ 'index.html': LOCAL_APP }), false);
    assert.equal(usesPlatformBackend({ 'index.html': REFERENCE_HTML }), false, 'no schema, no backend');
    // the platform normaliser keeps both files
    const out = injectSdk(BACKEND_FILES, { sdk: loadVibeSdk(), enabled: true });
    assert.ok(out['vibe.js'] && out['vibe.schema.json']);
});

test('personal scope: every table must be owner, and the rules say there is no admin role', () => {
    const rules = backendRequiredRules({ accounts: true, scope: 'personal' });
    assert.match(rules, /EVERY table uses "owner"/);
    assert.match(rules, /no admin role/);
    assert.doesNotMatch(rules.split('Reference app')[0], /use "public_read"/);
});

test('schemaLeakProblems flags authenticated tables and private columns in public ones; sanitizeSchema makes them owner', () => {
    const schema = (access, cols) => JSON.stringify({ version: 1, tables: { orders: { access, columns: cols } } });
    const f = (access, cols) => ({ 'index.html': 'x', 'vibe.schema.json': schema(access, cols) });
    const plain = { item: { type: 'text' } };
    assert.deepEqual(schemaLeakProblems(f('owner', { phone: { type: 'text' } })), []);
    assert.deepEqual(schemaLeakProblems(f('public_read', plain)), []);
    assert.match(schemaLeakProblems(f('authenticated', plain))[0], /anyone with an email address/);
    assert.match(schemaLeakProblems(f('public_read', { customer_phone: { type: 'text' } }))[0], /customer_phone/);
    assert.deepEqual(schemaLeakProblems({ 'index.html': 'x' }), []);
    assert.deepEqual(schemaLeakProblems({ 'vibe.schema.json': '{not json' }), []);
    const fixed = sanitizeSchema(f('authenticated', plain));
    assert.equal(fixed.changed, true);
    assert.equal(JSON.parse(fixed.files['vibe.schema.json']).tables.orders.access, 'owner');
    assert.equal(sanitizeSchema(f('owner', plain)).changed, false);
    assert.equal(JSON.parse(sanitizeSchema(f('public_read', { email: { type: 'text' } })).files['vibe.schema.json']).tables.orders.access, 'owner');
});

test('the rules block carries the reference, the three access levels and no secret', () => {
    const rules = backendRequiredRules({ accounts: true, shared: true, scope: 'public' });
    for (const k of ['public_read', '"owner"', 'vibe.auth.ready', 'vibe.schema.json', 'No polling timers', 'NEVER use "authenticated"']) assert.ok(rules.includes(k), k);
    assert.ok(rules.includes('<script src="vibe.js"></script>'));
    assert.doesNotMatch(rules, /sk-|api[_-]?key\s*[:=]|AKIA|-----BEGIN/i);
    assert.match(unsupportedRules({ push: true, messaging: false, unsupported: ['push'] }), /push notifications/);
    assert.equal(unsupportedRules({ push: false, messaging: false, unsupported: [] }), '');
    assert.ok(VIBE_RULES.length > 5000 && withVibeRules('x', true).includes(VIBE_RULES), 'base rules untouched');
});

// ---------- the gate, through the real generateApp
const GOOD_SCAN = undefined;
function fakeLlm(replies) {
    const calls = [];
    return { calls, isOpen: () => false, chat: async ({ model }) => { calls.push(model); const r = replies[Math.min(calls.length - 1, replies.length - 1)]; if (r instanceof Error) throw r; return { text: r, costUsd: 0 }; } };
}
const localReply = block('index.html', LOCAL_APP);
const backendReply = block('index.html', REFERENCE_HTML) + '\n' + block('vibe.schema.json', REFERENCE_SCHEMA);
const ownerReply = block('index.html', REFERENCE_HTML) + '\n' + block('vibe.schema.json', REFERENCE_SCHEMA.replace('public_read', 'owner')); // what a personal (per-person) app should return

async function run(prompt, replies, { vibeOn = true, models = ['m1'] } = {}) {
    const plan = createCapabilityPlan(prompt, { vibeOn });
    const llm = fakeLlm(replies);
    const r = await generateApp({ prompt, llm: plan.llm(llm), models, rules: 'RULES' + plan.rules(), check: async (files) => plan.check(files, staticChecks(files, { vibe: vibeOn })), scan: GOOD_SCAN });
    return { r, plan, llm, fin: r.ok ? plan.finish(r.files) : null };
}

test('a backend request answered with a local app gets one fix pass and uses the backend when the fix works', async () => {
    const { r, llm, fin } = await run('A guestbook where everyone can read all the messages', [localReply, backendReply]);
    assert.equal(r.ok, true); assert.equal(llm.calls.length, 2); assert.equal(r.fixes, 1);
    assert.equal(fin.record.mode, 'platform');
    assert.deepEqual(fin.record.notice, ['public']); // a public board says so; nothing else is added
});

test('a draft that ignores the backend twice ships as a device-only app with the notice, never as a silent fallback and never as a failed build', async () => {
    const { r, llm, fin } = await run('Libro de visitas para mi boda', [localReply, localReply]);
    assert.equal(r.ok, true); assert.equal(llm.calls.length, 2);
    assert.equal(fin.record.mode, 'device_only');
    assert.equal(fin.record.gateFix, true);
    assert.match(fin.files['index.html'], /data-vb-note="local"/);
    assert.match(fin.files['index.html'], /Los datos se quedan en este teléfono/);
});

test('the fix prompt names the backend problem', async () => {
    const seen = [];
    const plan = createCapabilityPlan('Todo list with login', { vibeOn: true });
    const llm = { isOpen: () => false, chat: async ({ messages }) => { seen.push(messages.map((m) => m.content).join('\n')); return { text: seen.length === 1 ? localReply : backendReply, costUsd: 0 }; } };
    await generateApp({ prompt: 'x', llm: plan.llm(llm), models: ['m1'], rules: 'R', check: async (f) => plan.check(f, staticChecks(f, { vibe: true })) });
    assert.ok(seen[1].includes(BACKEND_MISSING_PROBLEM.slice(0, 60)));
});

test('each model gets its own first draft and fix pass', async () => {
    const { r, llm } = await run('Forum for gardeners', [new Error('provider down'), localReply, backendReply], { models: ['m1', 'm2'] });
    assert.equal(r.ok, true);
    assert.deepEqual(llm.calls, ['m1', 'm2', 'm2']);
    assert.equal(r.model, 'm2');
});

test('platform off: device-only rules, notice in the request language, and an app that uses vibe is still rejected by the normal check', async () => {
    const plan = createCapabilityPlan('Quiz da turma em que os alunos respondem e o professor vê as notas', { vibeOn: false });
    assert.ok(plan.rules().includes(DEVICE_ONLY_RULES.trim().slice(0, 40)));
    const { fin } = await run('Quiz da turma em que os alunos respondem e o professor vê as notas', [localReply], { vibeOn: false });
    assert.equal(fin.record.mode, 'device_only');
    assert.match(fin.files['index.html'], /Os dados ficam neste celular/);
    const bad = await run('Quiz da turma em que os alunos respondem', [backendReply, localReply], { vibeOn: false });
    assert.equal(bad.r.ok, true); // the fix pass removed the vibe calls
});

test('a request that needs nothing is untouched: no rules, no notice, mode none', async () => {
    const { plan, fin } = await run('A memory card game with three levels', [localReply]);
    assert.equal(plan.rules(), '');
    assert.equal(fin.record.mode, 'none');
    assert.equal(fin.files['index.html'], LOCAL_APP);
    assert.equal(fin.record.notice, undefined);
});

test('push and email to others: notice for exactly those, even when the backend is used', async () => {
    const p = 'Medication reminder that sends push notifications and emails my family when I miss a dose';
    const { plan, fin } = await run(p, [localReply]);
    assert.match(plan.rules(), /NOT AVAILABLE: push, messaging/);
    assert.deepEqual(fin.record.notice, ['push', 'messaging']);
    assert.match(fin.files['index.html'], /Push notifications are not available/);
    assert.match(fin.files['index.html'], /Nothing is sent from this app/);
    const both = await run('Todo with login and push notifications', [ownerReply]);
    assert.deepEqual(both.fin.record.notice, ['push']);
    assert.equal(both.fin.record.mode, 'platform');
});

test('the record holds codes only: no prompt text', async () => {
    const { fin } = await run('Guestbook for the wedding of Zelda and Link where everyone writes', [localReply, localReply]);
    assert.doesNotMatch(JSON.stringify(fin.record), /Zelda|Link|wedding/i);
});

// ---------- smoke summary
test('summarizeSmoke reports fixed codes and says plainly when no browser ran', () => {
    assert.deepEqual(summarizeSmoke(null), { status: 'skipped', codes: ['no_browser'] });
    assert.deepEqual(summarizeSmoke({ loaded: true, stats: { text: 10, elements: 3 }, calls: { auth: 2, db: 1, storage: 0 }, errors: 0 }, { needsBackend: true }), { status: 'ok', codes: [] });
    assert.deepEqual(summarizeSmoke({ loaded: true, stats: { text: 0, elements: 0 }, errors: 1 }).codes, ['runtime_error', 'blank']);
    assert.deepEqual(summarizeSmoke({ loaded: true, stats: { text: 5, elements: 1 }, calls: { auth: 0, db: 0, storage: 0 } }, { needsBackend: true }).codes, ['backend_untouched']);
    assert.deepEqual(summarizeSmoke({ loaded: true, stats: { text: 5, elements: 1 }, calls: { auth: 0, db: 0, storage: 0 } }, { needsBackend: false }).codes, []);
    assert.ok(COUNTER_SCRIPT.includes('__vbCalls'));
});

// ---------- browser (needs Chrome and puppeteer-core, like runtime.test.mjs)
const hasPuppeteer = await import('puppeteer-core').then(() => true, () => false);
const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
const real = (n, f) => test(n, { skip: CHROME && hasPuppeteer ? false : 'needs Chrome and puppeteer-core installed' }, f);

real('the reference app loads in the real browser check, calls vibe.auth and vibe.db in the dry run, and shows content', async () => {
    const report = {};
    const r = await fullChecks(BACKEND_FILES, { vibe: true, chrome: CHROME, needsBackend: true, report });
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    assert.deepEqual(report.smoke, { status: 'ok', codes: [] });
});
real('a blank page fails the check; a local app does not count as touching the backend', async () => {
    const blank = { 'index.html': `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body><!--${'x'.repeat(250)}--></body></html>` };
    const r = await fullChecks(blank, { vibe: true, chrome: CHROME });
    assert.equal(r.ok, false); assert.ok(r.problems.some((p) => /blank/.test(p)));
});
real('an app that needs the backend but never calls it is reported as backend_untouched (a warning, not a failure)', async () => {
    const page = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><script src="vibe.js"></script></head><body><h1>Board</h1><button id="b" type="button">Hello</button><!--${'x'.repeat(220)}--><script>function save(){ vibe.auth.user().then(function(u){ return vibe.db.from('posts').insert({ author: 'a', text: 'b' }); }).catch(function(){}); }</script></body></html>`;
    const report = {};
    const r = await fullChecks({ 'index.html': page, 'vibe.schema.json': REFERENCE_SCHEMA }, { vibe: true, chrome: CHROME, needsBackend: true, report });
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    assert.deepEqual(report.smoke, { status: 'warn', codes: ['backend_untouched'] });
});

// ---------- privacy: no table readable by every signed-in person ships
const leakyReply = block('index.html', REFERENCE_HTML.replace(/posts/g, 'orders')) + '\n' + block('vibe.schema.json', REFERENCE_SCHEMA.replace('public_read', 'authenticated').replace(/posts/g, 'orders'));
const leakyApp = REFERENCE_HTML.replace(/posts/g, 'orders');

test('a draft with an "authenticated" table is sent back with the reason; the fix is accepted and nothing is rewritten', async () => {
    const { r, llm, fin } = await run('Todo list with login so my tasks are saved in the cloud', [leakyReply, ownerReply]);
    assert.equal(r.ok, true); assert.equal(llm.calls.length, 2);
    assert.equal(fin.record.schemaFixed, undefined);
});

test('a draft that keeps the "authenticated" table after the fix pass ships with the table made private and the notice says so', async () => {
    const { r, fin } = await run('Todo list with login so my tasks are saved in the cloud', [leakyReply, leakyReply]);
    assert.equal(r.ok, true);
    assert.equal(JSON.parse(fin.files['vibe.schema.json']).tables.orders.access, 'owner');
    assert.equal(fin.record.schemaFixed, true);
    assert.match(fin.files['index.html'], /You only see your own entries/);
    assert.doesNotMatch(JSON.stringify(fin.files), /authenticated/);
});

test('a public board ships with the "everything posted is visible" notice in the request language', async () => {
    const { fin } = await run('Libro de visitas donde todos pueden leer los mensajes', [backendReply]);
    assert.equal(fin.record.mode, 'platform'); assert.equal(fin.record.scope, 'public');
    assert.match(fin.files['index.html'], /Todo lo que se publica aquí lo ve cualquier persona/);
});

test('overview requests (an owner reading customers\' orders, a teacher reading scores, a group reading expenses) never get a shared table: device-only with notice, even with the platform on', async () => {
    for (const p of ['A shop where customers sign in and place orders and I see all the orders', 'Classroom quiz where students log in and the teacher sees all scores', 'App para dividir gastos entre amigos, todos ven quién debe']) {
        const plan = createCapabilityPlan(p, { vibeOn: true });
        assert.equal(plan.needs.scope, 'overview', p);
        assert.ok(plan.rules().includes('CANNOT BE PROVIDED SAFELY'), p);
        assert.ok(!plan.rules().includes('Reference app'), p);
        const { fin } = await run(p, [localReply]);
        assert.equal(fin.record.mode, 'device_only', p);
        assert.match(fin.files['index.html'], /data-vb-note/);
    }
});

// ---------- every table owner unless the request is a public board (review of #171, finding 1)
// A model that does not obey: it answers the fix pass with the same thing. Column names here are NOT private-looking, so only the
// scope rule can catch them (the old guard looked at "authenticated" and private-looking columns only).
const tableReply = (access, table = 'orders') => block('index.html', REFERENCE_HTML.replace(/posts/g, table)) + '\n' + block('vibe.schema.json', REFERENCE_SCHEMA.replace('public_read', access).replace(/posts/g, table));
const accessOf = (fin, table = 'orders') => JSON.parse(fin.files['vibe.schema.json']).tables[table].access;

test('personal scope: a public_read or authenticated table with harmless column names is sent back once, then shipped as owner with the notice', async () => {
    for (const access of ['public_read', 'authenticated']) {
        const { r, llm, fin } = await run('Todo list with login so my tasks are saved in the cloud', [tableReply(access, 'tasks'), tableReply(access, 'tasks')]);
        assert.equal(r.ok, true, access); assert.equal(llm.calls.length, 2, `${access}: one fix pass`);
        assert.equal(accessOf(fin, 'tasks'), 'owner', access);
        assert.equal(fin.record.schemaFixed, true, access);
        assert.match(fin.files['index.html'], /You only see your own entries/, access);
    }
});

test('overview scope that still uses the platform: every table owner and the "only your own entries" notice, even when the model already wrote owner', async () => {
    const shop = 'A shop where customers sign in and place orders and I see all the orders';
    const leak = await run(shop, [tableReply('public_read'), tableReply('public_read')]);
    assert.equal(leak.llm.calls.length, 2); assert.equal(accessOf(leak.fin), 'owner');
    assert.match(leak.fin.files['index.html'], /You only see your own entries/);
    const already = await run(shop, [tableReply('owner')]);
    assert.equal(already.llm.calls.length, 1); assert.equal(already.fin.record.mode, 'platform');
    assert.deepEqual(already.fin.record.notice, ['ownonly']); // the creator asked for an all-orders view; the app must say it does not have one
});

test('public scope is the only one allowed public_read (harmless columns), and a public table still never ships private columns', async () => {
    const board = 'Libro de visitas donde todos pueden leer los mensajes';
    const ok = await run(board, [tableReply('public_read', 'posts')]);
    assert.equal(ok.llm.calls.length, 1); assert.equal(accessOf(ok.fin, 'posts'), 'public_read'); assert.deepEqual(ok.fin.record.notice, ['public']);
    const auth = await run(board, [tableReply('authenticated', 'posts'), tableReply('authenticated', 'posts')]);
    assert.equal(accessOf(auth.fin, 'posts'), 'public_read', 'see the public-scope tests below');
});

// ---------- customize and tweak get the same guard (review of #171, finding 2)
const colsOf = (extra = {}) => ({ author: { type: 'text', required: true }, text: { type: 'text', required: true }, ...extra });
const schemaOf = (tables) => JSON.stringify({ version: 1, tables: Object.fromEntries(Object.entries(tables).map(([n, [access, columns]]) => [n, { access, columns: columns || colsOf() }])) });
const EXISTING = { 'index.html': REFERENCE_HTML.replace(/posts/g, 'orders'), 'vibe.schema.json': schemaOf({ orders: ['authenticated'] }) }; // a project built before the guard: its table is "authenticated"
const editHtml = (tables) => EXISTING['index.html'].replace('</body>', `<script>${Object.keys(tables).filter((t) => t !== 'orders').map((t) => `vibe.db.from('${t}').select({ limit: 1 }).catch(function () {});`).join('')}</script></body>`);
const editReply = (tables) => block('index.html', editHtml(tables)) + '\n' + block('vibe.schema.json', schemaOf(tables));

async function runEdit(kind, replies, existing = EXISTING, prompt = 'Change the button colour') {
    const plan = planForBuild({ kind, prompt, vibeOn: true, existing });
    assert.ok(plan, `a ${kind} gets a plan`);
    const llm = fakeLlm(replies);
    const r = await generateApp({ prompt, kind, existing, llm: plan.llm(llm), models: ['m1'], rules: 'R' + plan.rules(), check: async (files) => plan.check(files, staticChecks(files, { vibe: true })), scan: GOOD_SCAN });
    return { r, llm, plan, fin: r.ok ? plan.finish(r.files) : null };
}

test('customize and tweak: a NEW "authenticated" table is sent back once, then shipped as owner with the notice when the model does not comply', async () => {
    for (const kind of ['customize', 'tweak']) {
        const leaky = editReply({ orders: ['authenticated'], notes: ['authenticated'] });
        const { r, llm, fin } = await runEdit(kind, [leaky, leaky]);
        assert.equal(r.ok, true, kind); assert.equal(llm.calls.length, 2, `${kind}: one fix pass`);
        const t = JSON.parse(fin.files['vibe.schema.json']).tables;
        assert.equal(t.notes.access, 'owner', kind);
        assert.equal(t.orders.access, 'authenticated', `${kind}: the project's existing table is not changed behind its back`);
        assert.match(fin.files['index.html'], /You only see your own entries/, kind);
        assert.equal(fin.record.mode, 'platform'); // the edited app uses the platform: recorded as such even though an edit is not classified
    }
});

test('an edit that leaves the existing shared table alone is not blamed for it: no fix pass, no rewrite, no notice', async () => {
    const { r, llm, fin } = await runEdit('tweak', [editReply({ orders: ['authenticated'] })]);
    assert.equal(r.ok, true); assert.equal(llm.calls.length, 1);
    assert.equal(JSON.parse(fin.files['vibe.schema.json']).tables.orders.access, 'authenticated');
    assert.doesNotMatch(fin.files['index.html'], /data-vb-note/);
});

test('an edit that makes a table authenticated, or adds a private column to a public table, is held to the rules', async () => {
    const existing = { ...EXISTING, 'vibe.schema.json': schemaOf({ orders: ['owner'], board: ['public_read'] }) };
    const opened = editReply({ orders: ['authenticated'], board: ['public_read'] });
    const a = await runEdit('customize', [opened, opened], existing);
    assert.equal(a.llm.calls.length, 2); assert.equal(JSON.parse(a.fin.files['vibe.schema.json']).tables.orders.access, 'owner');
    const phone = editReply({ orders: ['owner'], board: ['public_read', colsOf({ phone: { type: 'text' } })] });
    const b = await runEdit('tweak', [phone, phone], existing);
    assert.equal(b.llm.calls.length, 2); assert.equal(JSON.parse(b.fin.files['vibe.schema.json']).tables.board.access, 'owner');
    assert.equal(JSON.parse(b.fin.files['vibe.schema.json']).tables.orders.access, 'owner');
});

test('planForBuild: new apps and edits get a plan; CAPABILITY_PLAN=off and an edit with the platform off do not', () => {
    for (const kind of ['generate', 'customize', 'tweak']) { assert.ok(planForBuild({ kind, prompt: 'x', vibeOn: true }), kind); assert.equal(planForBuild({ kind, prompt: 'x', vibeOn: true, off: true }), null, kind); }
    assert.equal(planForBuild({ kind: 'tweak', prompt: 'x', vibeOn: false }), null);
    assert.ok(planForBuild({ kind: 'generate', prompt: 'x', vibeOn: false }));
    assert.equal(planForBuild({ kind: 'tweak', prompt: 'make it red', vibeOn: true }).rules(), '', 'an edit adds no rules');
});

// ---------- "Data stays on this phone" must be true (review of #171, finding 3)
const aiApp = LOCAL_APP.replace('</head>', '<script src="vibe.js"></script></head>').replace('</body>', '<script>function ask(){ return vibe.ai.chat([{ role: "user", content: "hi" }]); }</script></body>');
const aiReply = block('index.html', aiApp);
const OVERVIEW = 'A shop where customers sign in and place orders and I see all the orders';

test('device-only: an app that still calls a vibe API (here vibe.ai, no schema) is sent back, and when it does not comply it is not shipped under the notice', async () => {
    const { r, llm } = await run(OVERVIEW, [aiReply, aiReply]);
    assert.equal(llm.calls.length, 2);
    assert.equal(r.ok, false, 'a build must never ship the "stays on this phone" notice on an app that calls the platform');
});

test('device-only: the fix pass names the problem and an obedient model ships a clean app with the notice', async () => {
    const seen = [];
    const plan = createCapabilityPlan(OVERVIEW, { vibeOn: true });
    const llm = { isOpen: () => false, chat: async ({ messages }) => { seen.push(messages.map((m) => m.content).join('\n')); return { text: seen.length === 1 ? aiReply : localReply, costUsd: 0 }; } };
    const r = await generateApp({ prompt: 'x', llm: plan.llm(llm), models: ['m1'], rules: 'R', check: async (f) => plan.check(f, staticChecks(f, { vibe: true })) });
    assert.equal(r.ok, true); assert.ok(seen[1].includes(DEVICE_CALLS_PROBLEM.slice(0, 50)));
    const fin = plan.finish(r.files);
    assert.equal(fin.record.mode, 'device_only'); assert.equal(usesAnyVibe(fin.files), false);
    assert.match(fin.files['index.html'], /Data stays on this phone/);
});

test('the next model in the chain gets a turn when the first keeps calling the platform under the device-only notice', async () => {
    const plan = createCapabilityPlan(OVERVIEW, { vibeOn: true });
    const llm = fakeLlm([aiReply, aiReply, localReply]);
    const r = await generateApp({ prompt: 'x', llm: plan.llm(llm), models: ['m1', 'm2'], rules: 'R', check: async (f) => plan.check(f, staticChecks(f, { vibe: true })) });
    assert.equal(r.ok, true); assert.equal(r.model, 'm2'); assert.equal(plan.finish(r.files).record.mode, 'device_only');
});

test('usesAnyVibe: calls count, the script tag and prose do not; an overview app that really uses auth + db + schema is a platform app, not a device-only one', async () => {
    assert.equal(usesAnyVibe({ 'index.html': '<script src="vibe.js"></script><p>good vibe. Welcome</p>' }), false);
    for (const code of ['vibe.storage.upload(f)', 'window.vibe.ai', 'window["vibe"].db', 'vibe["auth"]']) assert.equal(usesAnyVibe({ 'index.html': `<script>${code}</script>` }), true, code);
    assert.equal(usesAnyVibe({ 'vibe.js': 'vibe.auth = 1' }), false, 'the SDK file itself is not the app');
    const plan = createCapabilityPlan(OVERVIEW, { vibeOn: true });
    assert.equal((await plan.check({ ...BACKEND_FILES, 'vibe.schema.json': REFERENCE_SCHEMA.replace('public_read', 'owner') }, { ok: true })).ok, true);
});

// ---------- the reference never publishes part of an email address (review of #171, finding 5)
test('the reference app posts under a display name the person typed, never under part of their email address', () => {
    assert.doesNotMatch(REFERENCE_HTML, /split\(\s*['"]@['"]/);
    assert.doesNotMatch(REFERENCE_HTML, /author:\s*[^,}]*email/);
    assert.match(REFERENCE_HTML, /<input id="name"/);
    assert.match(REFERENCE_HTML, /author:\s*name\b/);
    assert.match(backendRequiredRules({ accounts: true, scope: 'public' }), /never the part of their email before the @/);
    assert.equal(staticChecks(BACKEND_FILES, { vibe: true }).ok, true);
});

// ---------- the notice language: unknown or thin evidence is English, never another language (review of #171, finding 6)
test('detectLang: a language without a notice, romanised Hindi, or a thin margin gives English, not a wrong language', () => {
    const english = [
        'todo app', 'Todo app with login', 'A budget app with login so each person has an account', // "app" is every language's word
        'mujhe ek todo app chahiye jisme mera data save ho aur login bhi ho', 'ek expense tracker banao jisme log login kar sake', // Hinglish
        "Voglio un'app per gestire le spese di casa con i miei amici e vedere chi deve cosa", 'una lista della spesa con la lista di cose che devo comprare', 'Un gestionale per il mio negozio con clienti e ordini', // Italian
        'Ik wil een todo app voor mijn taken met inloggen', 'Een app om mijn uitgaven bij te houden voor het hele gezin', // Dutch
        'مجھے ایک ایپ چاہیے جس میں میں اپنے خرچے لکھ سکوں', 'ایک ٹوڈو ایپ بنائیں', // Urdu (Arabic script, no Arabic or Persian notice fits)
        'Tôi muốn một ứng dụng để ghi chép chi tiêu của gia đình', 'ฉันต้องการแอปจดรายจ่าย', 'আমি একটি খরচের অ্যাপ চাই', 'אני רוצה אפליקציה לניהול הוצאות', // Vietnamese, Thai, Bengali, Hebrew
        'Nataka programu ya kufuatilia matumizi yangu na watu wa familia', // Swahili
        'Хочу додаток для обліку витрат і доходів', // Ukrainian
    ];
    for (const p of english) assert.equal(detectLang(p), 'en', p);
    // The notice itself is English for them, and the page says so.
    assert.match(injectNotice({ 'index.html': '<body></body>' }, ['device'], detectLang(english[5]))['index.html'], /Data stays on this phone/);
});

test('detectLang still finds the languages that have a notice, including short prompts', () => {
    const cases = { es: ['Quiero una app para llevar mis gastos y que todos mis amigos puedan iniciar sesión', 'Libro de visitas para mi boda', 'Un foro de la comunidad para vecinos'], pt: ['Quero um app para controlar meus gastos com login para os clientes'], fr: ['Je veux une application pour suivre mes dépenses avec connexion', "Un livre d'or en ligne où tout le monde peut laisser un message"], de: ['Ich möchte eine App für meine Ausgaben mit Anmeldung'], fa: ['برنامه‌ای برای ثبت چک'], ar: ['يرجى بناء تطبيق'], hi: ['एक ऐप बनाओ'], ru: ['Хочу приложение для расходов'], id: ['Aplikasi penghitung kalori sederhana'], tr: ['Kullanıcıların giriş yaptığı bir uygulama'] };
    for (const [lang, ps] of Object.entries(cases)) for (const p of ps) assert.equal(detectLang(p), lang, p);
});

// ---------- smoke check honesty (review of #171, finding 7)
test('summarizeSmoke: a run that did not finish (timeout, browser died) is skipped, never ok; errors found before it still win', () => {
    assert.deepEqual(summarizeSmoke({ loaded: true, aborted: 'timeout' }), { status: 'skipped', codes: ['timeout'] });
    assert.deepEqual(summarizeSmoke({ loaded: true, aborted: 'harness' }), { status: 'skipped', codes: ['harness'] });
    assert.deepEqual(summarizeSmoke({ loaded: true, aborted: 'timeout', errors: 1 }).codes, ['runtime_error']);
    assert.deepEqual(summarizeSmoke({ loaded: true, stats: { text: 5, elements: 1 } }), { status: 'ok', codes: [] });
});

test('blankFailsBuild: on by default; SMOKE_BLANK_CHECK=off and CAPABILITY_PLAN=off both turn it into a report only', () => {
    assert.equal(blankFailsBuild({}), true);
    assert.equal(blankFailsBuild({ SMOKE_BLANK_CHECK: 'off' }), false);
    assert.equal(blankFailsBuild({ CAPABILITY_PLAN: 'off' }), false);
    assert.equal(blankFailsBuild({ CAPABILITY_PLAN: 'on', SMOKE_BLANK_CHECK: 'on' }), true);
});

real('a blank page is still reported (warn / blank) but does not fail the build when the blank check is off', async () => {
    const blank = { 'index.html': `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body><!--${'x'.repeat(250)}--></body></html>` };
    const report = {};
    const r = await fullChecks(blank, { vibe: true, chrome: CHROME, report, blankFails: false });
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    assert.deepEqual(report.smoke, { status: 'warn', codes: ['blank'] });
});

real('a click that never returns is reported as skipped (timeout), not ok', async () => {
    const hang = { 'index.html': `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body><h1>Hang</h1><button id="b" type="button" onclick="while(true){}">Go</button><!--${'x'.repeat(250)}--></body></html>` };
    const report = {};
    const r = await fullChecks(hang, { vibe: false, chrome: CHROME, report, timeoutMs: 3000 });
    assert.equal(r.ok, true, 'a harness timeout is not an app bug');
    assert.deepEqual(report.smoke, { status: 'skipped', codes: ['timeout'] });
});

// ---------- an edit may not widen a table (recheck of #171, M1)
const DIARY = { ...EXISTING, 'vibe.schema.json': schemaOf({ orders: ['owner'] }) }; // a private diary: each person's own rows
const tablesIn = (fin) => JSON.parse(fin.files['vibe.schema.json']).tables;

test('a tweak that flips a private owner table to public_read (harmless column names) is sent back, then forced back to owner with the notice', async () => {
    for (const kind of ['tweak', 'customize']) {
        const flip = editReply({ orders: ['public_read'] });
        const { r, llm, fin } = await runEdit(kind, [flip, flip], DIARY);
        assert.equal(r.ok, true, kind); assert.equal(llm.calls.length, 2, `${kind}: one fix pass`);
        assert.equal(tablesIn(fin).orders.access, 'owner', kind);
        assert.equal(fin.record.schemaFixed, true, kind);
        assert.match(fin.files['index.html'], /You only see your own entries/, kind);
    }
});

test('an edit may not widen owner to authenticated, and public_read to authenticated goes back to public_read, not narrower', async () => {
    const a = editReply({ orders: ['authenticated'] });
    const one = await runEdit('tweak', [a, a], DIARY);
    assert.equal(tablesIn(one.fin).orders.access, 'owner');
    const pub = { ...EXISTING, 'vibe.schema.json': schemaOf({ orders: ['public_read'] }) };
    const two = await runEdit('tweak', [a, a], pub);
    assert.equal(tablesIn(two.fin).orders.access, 'public_read', 'back to what it was, not narrower');
});

test('an edit that adds a public table to an app that has none is held; an app that already has a public table may add another; narrowing is free', async () => {
    const add = editReply({ orders: ['owner'], board: ['public_read'] });
    const none = await runEdit('customize', [add, add], DIARY);
    assert.equal(none.llm.calls.length, 2); assert.equal(tablesIn(none.fin).board.access, 'owner'); assert.equal(tablesIn(none.fin).orders.access, 'owner');
    const withPublic = { ...EXISTING, 'vibe.schema.json': schemaOf({ orders: ['public_read'] }) };
    const more = await runEdit('customize', [editReply({ orders: ['public_read'], board: ['public_read'] })], withPublic);
    assert.equal(more.llm.calls.length, 1); assert.equal(tablesIn(more.fin).board.access, 'public_read'); assert.equal(more.fin.record.schemaFixed, undefined);
    const narrow = await runEdit('tweak', [editReply({ orders: ['owner'] })], withPublic);
    assert.equal(narrow.llm.calls.length, 1); assert.equal(tablesIn(narrow.fin).orders.access, 'owner');
});

test('a customize on a device-only app (no schema at all) that adds a public_read table is held', async () => {
    const local = { 'index.html': LOCAL_APP };
    const add = block('index.html', editHtml({ orders: ['x'] })) + '\n' + block('vibe.schema.json', schemaOf({ orders: ['public_read'] }));
    const { llm, fin } = await runEdit('customize', [add, add], local);
    assert.equal(llm.calls.length, 2); assert.equal(tablesIn(fin).orders.access, 'owner');
});

// ---------- the blank check must not fail apps that are not blank (recheck of #171, S1)
test('settledStats: measures once when the page shows something, keeps measuring while it looks empty, and gives up after the settle time', async () => {
    let n = 0; const waits = [];
    const shows = await settledStats(async () => { n += 1; return { text: 3, elements: 0 }; }, 4000, async (ms) => { waits.push(ms); });
    assert.equal(n, 1); assert.deepEqual(waits, []); assert.equal(shows.text, 3);
    n = 0; const late = await settledStats(async () => { n += 1; return n < 5 ? { text: 0, elements: 0 } : { text: 0, elements: 2 }; }, 4000, async () => {});
    assert.equal(n, 5); assert.equal(late.elements, 2);
    n = 0; const never = await settledStats(async () => { n += 1; return { text: 0, elements: 0 }; }, 4000, async () => {});
    assert.equal(n, 1 + 4000 / 500); assert.deepEqual(never, { text: 0, elements: 0 });
    n = 0; await settledStats(async () => { n += 1; return { text: 0, elements: 0 }; }, 0, async () => {}); assert.equal(n, 1, 'settle 0 = one look');
    assert.equal(BLANK_SETTLE_MS, 4000);
    assert.equal(await settledStats(async () => undefined, 4000, async () => {}), undefined);
});

const pageWith = (body, script = '') => ({ 'index.html': `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:0}</style></head><body>${body}<!--${'x'.repeat(250)}--><script>${script}</script></body></html>` });

real('an app drawn with divs and CSS only (no text, no control, no canvas) is not blank', async () => {
    const lamp = pageWith('<div style="width:120px;height:120px;border-radius:60px;background:radial-gradient(#ff0,#a60);margin:40px"></div><div style="width:40px;height:10px;background:#444"></div>');
    const report = {};
    const r = await fullChecks(lamp, { vibe: false, chrome: CHROME, report });
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    assert.deepEqual(report.smoke, { status: 'ok', codes: [] });
});

real('an app whose content appears 2.5 seconds after load is not blank', async () => {
    const slow = pageWith('<div id="root"></div>', 'setTimeout(function(){ document.getElementById("root").innerHTML = "<h1>Ready</h1>"; }, 2500);');
    const report = {};
    const r = await fullChecks(slow, { vibe: false, chrome: CHROME, report });
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    assert.deepEqual(report.smoke, { status: 'ok', codes: [] });
});

real('a page that stays empty after the settle time, even with a coloured body, is still blank', async () => {
    const empty = pageWith('', 'document.body.style.background = "#123";');
    const r = await fullChecks(empty, { vibe: false, chrome: CHROME });
    assert.equal(r.ok, false); assert.ok(r.problems.some((p) => /blank/.test(p)));
});

// ---------- public scope: authenticated becomes public_read, never an exposed identity column (recheck of #171, S2)
test('a community board whose model wrote "authenticated" for its comments ships them readable by the community, with the public notice and not the own-entries one', async () => {
    const board = 'Libro de visitas donde todos pueden leer los mensajes';
    const { r, llm, fin } = await run(board, [tableReply('authenticated', 'comments'), tableReply('authenticated', 'comments')]);
    assert.equal(r.ok, true); assert.equal(llm.calls.length, 2, 'still sent back once first');
    assert.equal(accessOf(fin, 'comments'), 'public_read');
    assert.deepEqual(fin.record.notice, ['public']);
    assert.doesNotMatch(fin.files['index.html'], /data-vb-note="local"[^]*solo ves tus propias/i);
});

test('public scope: an authenticated table with an email, user_id or phone column becomes owner (never public_read) and says so', () => {
    for (const col of ['email', 'user_id', 'phone', 'owner_id', 'e_mail']) {
        const files = { 'vibe.schema.json': schemaOf({ comments: ['authenticated', colsOf({ [col]: { type: 'text' } })] }) };
        const out = sanitizeSchema(files, { scope: 'public' });
        assert.equal(JSON.parse(out.files['vibe.schema.json']).tables.comments.access, 'owner', col); assert.equal(out.owner, true, col);
    }
    const ok = sanitizeSchema({ 'vibe.schema.json': schemaOf({ comments: ['authenticated'] }) }, { scope: 'public' });
    assert.equal(JSON.parse(ok.files['vibe.schema.json']).tables.comments.access, 'public_read'); assert.equal(ok.owner, false);
    for (const scope of ['personal', 'overview', 'none']) assert.equal(JSON.parse(sanitizeSchema({ 'vibe.schema.json': schemaOf({ comments: ['authenticated'] }) }, { scope }).files['vibe.schema.json']).tables.comments.access, 'owner', scope);
});

test('private-looking column names match whole words: scorecard and discard are fine on a public table, card and card_number are not', () => {
    const leaks = (cols) => schemaLeakProblems({ 'vibe.schema.json': schemaOf({ t: ['public_read', Object.fromEntries(cols.map((c) => [c, { type: 'text' }]))] }) });
    assert.deepEqual(leaks(['scorecard', 'discard', 'title']), []);
    for (const c of ['card', 'card_number', 'credit_card', 'user_id']) assert.equal(leaks([c]).length, 1, c);
});

// ---------- stray SDK use through an alias or a built name (recheck of #171, S3)
const scriptOf = (code) => ({ 'index.html': `<body><script>${code}</script></body>` });

test('usesAnyVibe sees aliases, destructuring, optional chaining, line breaks and bracket access on the global object', () => {
    for (const code of ['const { ai } = vibe;', 'var v = vibe;', 'var v = window.vibe;', 'vibe?.ai.ask()', 'vibe\n.ai.ask()', 'vibe .ai.ask()', 'window["vi" + "be"].ai', 'window["v" + "ibe"]', 'self["vibe"]', "globalThis['vibe'].db", 'this["vibe"]']) assert.equal(usesAnyVibe(scriptOf(code)), true, code);
    assert.equal(usesAnyVibe({ 'index.html': '<body onclick="vibe .ai.ask()"></body>' }), true, 'inline handler');
    assert.equal(usesAnyVibe({ 'app.js': 'const k = vibe;' }), true, 'a separate script file');
});

test('usesAnyVibe leaves the word vibe in prose, strings, comments and an app\'s own score alone', () => {
    for (const code of ['var s = "good vibe";', 'var t = `<p>vibe check</p>`;', '// vibe check\nvar a = 1;', '/* vibe */ var b = 2;', 'var vibe = 50; show(vibe);', 'var x = window.innerWidth; this[k] = 1; self[name]; window["innerWidth"];', 'var u = ("vi" + "be");']) assert.equal(usesAnyVibe(scriptOf(code)), false, code);
    assert.equal(usesAnyVibe({ 'index.html': '<p>good vibe. Welcome</p><script src="vibe.js"></script>' }), false);
    assert.equal(usesAnyVibe({ 'index.html': '<p>vibe\n.ai</p>' }), false, 'text outside scripts is not code');
});

test('device-only: an app that reaches the SDK through an alias is sent back, and rejected when it keeps doing it', async () => {
    const aliased = block('index.html', LOCAL_APP.replace('</head>', '<script src="vibe.js"></script></head>').replace('</body>', '<script>var v = vibe; function ask(){ return v.ai.chat([]); }</script></body>'));
    const { r, llm } = await run(OVERVIEW, [aliased, aliased]);
    assert.equal(llm.calls.length, 2); assert.equal(r.ok, false);
});

// ---------- the reference never prints an identity column of a row (recheck of #171, mutation survivor)
test('the reference app prints only declared, non-identity columns of the rows it lists (no row.email, row.user_id, ...)', () => {
    const used = [...REFERENCE_HTML.matchAll(/\brow\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
    const declared = Object.keys(JSON.parse(REFERENCE_SCHEMA).tables.posts.columns);
    assert.ok(used.length > 0);
    for (const col of used) assert.ok(declared.includes(col), `row.${col} is not a declared column`);
    assert.deepEqual(schemaLeakProblems({ 'vibe.schema.json': REFERENCE_SCHEMA }), []);
    // the check itself: a reference that printed the email would be caught
    const mutated = REFERENCE_HTML.replace('row.author', 'row.email');
    assert.ok([...mutated.matchAll(/\brow\.([A-Za-z_$][\w$]*)/g)].some((m) => !declared.includes(m[1])));
});
