// Regression tests for the three prompts of the 16 Dec hands-on comparison (report.md): the poll came out private to each person,
// the shop kept its WhatsApp number in the owner's browser, neither asked for what only the maker knows, and the notes said "Verify"
// next to "has not been tried". Fakes only: a stand-in model, an in-memory platform, a headless browser when one is installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { analyzeNeeds } from '../../lib/backendneeds.js';
import { createBackendPlan, NOT_SHARED_PROBLEM, GROUP_MISSING_PROBLEM } from '../../lib/backendplan.js';
import { GROUP_REFERENCE_HTML, GROUP_REFERENCE_SCHEMA } from '../../lib/sharedapps.js';
import { detectSlots, mustAskQuestion, findPhone, slotProblems, slotRules, addSampleNotice, withSlotNotes, SAMPLE_WHATSAPP, SAMPLE_NOTICE_ID } from '../../lib/appslots.js';
import { createBuildExtras } from '../../lib/buildextras.js';
import { flowCheck, flowKind, createFlowStore, readWhatsAppUrl, withFlowNote } from '../../lib/flowcheck.js';
import { filesForRun } from '../../lib/browsercheck.js';
import { parseSchemaFile, schemaProblems } from '../../lib/dataschema.js';
import { generateApp } from '../../lib/generate.js';
import { staticChecks } from '../../lib/checks.js';
import { worker, FILE } from '../collab/harness.mjs';

const HABIT = 'a habit tracker with daily streaks that saves my data';
const SHOP = 'a small shop page where people can order by WhatsApp';
const POLL = 'a team lunch poll where everyone can vote and see results';
const ON = { SHARED_APPS_ENABLED: 'true', APP_SLOTS_ENABLED: 'true', FLOW_CHECK_ENABLED: 'true', GUEST_WRITE_ENABLED: 'true' };
const withEnv = async (env, fn) => { const old = {}; for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; } try { return await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } } };
const answered = (base, lines) => `${base}\n\nBefore building, the person was asked and answered. Build what the answer describes, and nothing else in its place.\n${lines}`;
const reply = (files) => Object.entries(files).map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n');
const llmOf = (...texts) => { const calls = []; return { calls, chat: async ({ messages }) => { calls.push(messages.map((m) => m.content)); return { text: texts[Math.min(calls.length - 1, texts.length - 1)], costUsd: 0.001 }; } }; };

// ---- 1. the poll: shared, not private to each person -------------------------------------------------------------------------------

test('cause: without the shared option the poll prompt is read as "one person reads other people\'s entries" and gets owner tables', () => {
    const before = analyzeNeeds(POLL);
    assert.equal(before.scope, 'overview', 'the word "team" made it an overview request');
    const plan = createBackendPlan({ enabled: true, vibeOn: true, words: POLL });
    assert.equal(plan.required, false);
    assert.match(plan.rules('R'), /ONE PERSON CANNOT READ OTHER PEOPLE'S ENTRIES/);
    // and the floor closed any public table to "owner"
    const draft = { 'index.html': '<script src="vibe.js"></script><script>vibe.auth.user();vibe.db.from("votes").select()</script>', 'vibe.schema.json': GROUP_REFERENCE_SCHEMA.replace('guest', 'public_read') };
    assert.equal(JSON.parse(plan.finish(draft).files['vibe.schema.json']).tables.votes.access, 'owner');
});

test('with the shared option the three prompts get the right scope', () => {
    assert.equal(analyzeNeeds(HABIT, { group: true }).scope, 'none');
    assert.equal(analyzeNeeds(SHOP, { group: true }).scope, 'none');
    assert.deepEqual(analyzeNeeds(POLL, { group: true }), { accounts: false, shared: true, backend: true, scope: 'group', pairs: false, identity: 'name' });
    // a request that wants proof of who voted signs people in; private data stays private
    assert.equal(analyzeNeeds('a team poll where voters sign in so votes cannot be faked', { group: true }).identity, 'signin');
    assert.equal(analyzeNeeds('a todo list with login so my tasks are saved', { group: true }).scope, 'personal');
    assert.equal(analyzeNeeds('customers book appointments and the owner sees all bookings', { group: true }).scope, 'overview');
});

const groupPlan = (words = POLL, extra = {}) => createBackendPlan({ enabled: true, vibeOn: true, words, shared: true, ...extra });
const GUEST_APP = { 'index.html': GROUP_REFERENCE_HTML, 'vibe.schema.json': GROUP_REFERENCE_SCHEMA };

test('the poll is built on a guest table everyone reads and anyone adds to with a typed name, without sign-in', () => {
    const plan = groupPlan();
    assert.equal(plan.required, true);
    const rules = plan.rules('- Self-contained: must work offline\n- Use localStorage to persist data where appropriate');
    assert.match(rules, /THIS REQUEST IS SHARED BY A GROUP/);
    assert.match(rules, /access "guest"/);
    assert.match(rules, /Do NOT add sign-in/);
    assert.match(rules, /anyone with the link can add or vote under any name/);
    assert.match(plan.turn.rule, /SHARED BY A GROUP/);
    const OK = { ok: true };
    assert.equal(plan.check(GUEST_APP, OK, 0), OK, 'a guest table and vibe.db without vibe.auth is what was asked');
    const done = plan.finish(GUEST_APP);
    assert.equal(JSON.parse(done.files['vibe.schema.json']).tables.votes.access, 'guest');
    assert.deepEqual(done.record, { scope: 'group', asked: true, used: true, identity: 'name' });
});

test('a poll draft that keeps votes private, or on the device, is sent back once', () => {
    const plan = groupPlan();
    const OK = { ok: true };
    const owner = { ...GUEST_APP, 'vibe.schema.json': GROUP_REFERENCE_SCHEMA.replace('guest', 'owner') };
    assert.deepEqual(plan.check(owner, OK, 0).problems, [NOT_SHARED_PROBLEM]);
    const local = { 'index.html': '<!doctype html><body><script>localStorage.setItem("votes","[]")</script></body>' };
    assert.deepEqual(plan.check(local, OK, 0).problems, [GROUP_MISSING_PROBLEM]);
    assert.equal(plan.check(local, OK, 1), OK, 'asked once only');
});

test('the maker chose sign-in: public_read, and a guest table is closed to public_read, never to owner', () => {
    const plan = groupPlan(POLL, { identity: 'signin' });
    assert.match(plan.rules('R'), /access "public_read"/);
    assert.doesNotMatch(plan.rules('R'), /Do NOT add sign-in/);
    const done = plan.finish(GUEST_APP);
    assert.equal(JSON.parse(done.files['vibe.schema.json']).tables.votes.access, 'guest', 'guest stays for a group app when the level is on');
    const noGuest = createBackendPlan({ enabled: true, vibeOn: true, words: 'Todo list with login', shared: true });
    const closed = noGuest.finish({ ...GUEST_APP, 'index.html': GUEST_APP['index.html'].replace('<script>', '<script>vibe.auth.user();') });
    assert.equal(JSON.parse(closed.files['vibe.schema.json']).tables.votes.access, 'owner', 'guest outside a group app closes to owner');
});

test('an existing table is never turned into a guest table by a change', () => {
    const existing = { ...GUEST_APP, 'vibe.schema.json': GROUP_REFERENCE_SCHEMA.replace('guest', 'public_read') };
    const plan = createBackendPlan({ enabled: true, vibeOn: true, kind: 'tweak', words: 'let everyone vote without signing in', existing, shared: true });
    assert.equal(JSON.parse(plan.finish(GUEST_APP).files['vibe.schema.json']).tables.votes.access, 'public_read');
});

test('the guest-only poll passes the schema checks without vibe.auth (only with the level on)', () => withEnv({ SHARED_APPS_ENABLED: 'true' }, () => {
    assert.equal(parseSchemaFile(GROUP_REFERENCE_SCHEMA).ok, true);
    assert.deepEqual(schemaProblems(GUEST_APP), []);
}));

test('a stand-in model whose first poll draft is private to each person ships the shared repair', async () => {
    const plan = groupPlan();
    const owner = { ...GUEST_APP, 'vibe.schema.json': GROUP_REFERENCE_SCHEMA.replace('guest', 'owner') };
    const llm = llmOf(reply(owner), reply(GUEST_APP));
    const r = await withEnv({ SHARED_APPS_ENABLED: 'true' }, () => generateApp({ prompt: POLL, llm, models: ['a'], rules: plan.rules('R'), data: plan.turn, check: (files, at) => plan.check(files, staticChecks(files, { vibe: true }), at?.pass) }));
    assert.equal(r.ok, true);
    assert.equal(llm.calls.length, 2);
    assert.match(llm.calls[1].at(-1), /each person would see only their own entries/);
    assert.equal(JSON.parse(plan.finish(r.files).files['vibe.schema.json']).tables.votes.access, 'guest');
});

// ---- 2. the shop: the WhatsApp number is the maker's, in the code -------------------------------------------------------------------

test('the shop prompt asks for the WhatsApp number first, with a recommended sample-number option', () => {
    const slots = detectSlots(SHOP);
    assert.deepEqual(slots.whatsapp, { mode: 'sample', number: SAMPLE_WHATSAPP, asked: false });
    const q = mustAskQuestion(slots, { ask: true, kind: 'generate' });
    assert.match(q.question, /WhatsApp number/);
    assert.match(q.options[0].label, /sample number.*recommended/);
    assert.equal(q.options.length, 2);
    assert.equal(mustAskQuestion(slots, { ask: false, kind: 'generate' }), null, 'a client that cannot show a question gets the default build');
    assert.equal(mustAskQuestion(slots, { ask: true, kind: 'tweak' }), null, 'only new apps');
    assert.equal(mustAskQuestion(detectSlots(HABIT), { ask: true, kind: 'generate' }), null, 'the habit tracker needs nothing');
});

test('the typed answer is the number; the example in the question is never read; a chosen sample stays a sample', () => {
    const typed = answered(SHOP, 'You asked: What WhatsApp number should orders go to? Type it with the country code (for example +44 7700 900123).\nThe person answered in their own words: +34 612 345 678');
    assert.deepEqual(detectSlots(typed).whatsapp, { mode: 'number', number: '34612345678', asked: true });
    assert.equal(mustAskQuestion(detectSlots(typed), { ask: true, kind: 'generate' }), null, 'never asked twice');
    const sample = answered(SHOP, 'You asked: What WhatsApp number should orders go to?\nThe person chose: Use a sample number for now (recommended) (Orders go to a sample number until you tell me yours.)');
    assert.equal(detectSlots(sample).whatsapp.mode, 'sample');
    const copy = answered(SHOP, 'You asked: What WhatsApp number should orders go to?\nThe person chose: Customers copy their order instead (No WhatsApp link.)');
    assert.equal(detectSlots(copy).whatsapp.mode, 'copy');
    assert.equal(detectSlots('a bakery shop, orders by WhatsApp to 0044 20 7946 0958').whatsapp.number, '442079460958');
    assert.equal(findPhone('open 2026, 9 to 5'), null);
});

test('the shop rules put the number in the code and forbid a visitor setup panel or localStorage', () => {
    const rules = slotRules(detectSlots(answered(SHOP, 'You asked: x\nThe person answered in their own words: +34 612 345 678')));
    assert.match(rules, /const WHATSAPP_NUMBER = '34612345678'/);
    assert.match(rules, /Never ask visitors for the shop's number/);
    assert.match(rules, /never keep them in localStorage/);
});

const SHOP_BAD = `<!doctype html><html><body><h1>Shop</h1><input id="wa" placeholder="Shop WhatsApp number"><button id="save">Save setup</button>
<button id="add">Add Bread</button><button id="order">Order on WhatsApp</button><p id="msg"></p>
<script>var cart=[];document.getElementById('save').onclick=function(){localStorage.setItem('shop_whatsapp',document.getElementById('wa').value)};
document.getElementById('add').onclick=function(){cart.push('Bread')};
document.getElementById('order').onclick=function(){var n=localStorage.getItem('shop_whatsapp');if(!n){document.getElementById('msg').textContent="Add the shop's WhatsApp number in Shop setup first";return}window.open('https://wa.me/'+n+'?text='+encodeURIComponent(cart.join(',')))};</script></body></html>`;
const shopGood = (n) => `<!doctype html><html><body><h1>Shop</h1><input id="name" placeholder="Your name">
<button id="add">Add Bread</button><button id="order">Order on WhatsApp</button><button id="copy">Copy order</button>
<script>const WHATSAPP_NUMBER = '${n}';var cart=[];document.getElementById('add').onclick=function(){cart.push('Bread x1 $3')};
document.getElementById('order').onclick=function(){if(!cart.length)return;window.open('https://wa.me/'+WHATSAPP_NUMBER+'?text='+encodeURIComponent('Order: '+cart.join(', ')+' - '+document.getElementById('name').value))};</script></body></html>`;

test('a shop draft that keeps the number in the visitor\'s browser is sent back', () => {
    const slots = detectSlots(SHOP);
    const problems = slotProblems({ 'index.html': SHOP_BAD }, slots);
    assert.ok(problems.some((p) => /is not in the code/.test(p)));
    assert.ok(problems.some((p) => /kept in localStorage/.test(p)));
    assert.deepEqual(slotProblems({ 'index.html': shopGood(SAMPLE_WHATSAPP) }, slots), []);
});

test('a sample number gets a reminder only the maker sees (the preview address), and the notes say so', () => {
    const slots = detectSlots(SHOP);
    const out = addSampleNotice({ 'index.html': shopGood(SAMPLE_WHATSAPP) }, slots)['index.html'];
    assert.match(out, new RegExp(`id="${SAMPLE_NOTICE_ID}"[^>]*hidden`), 'hidden by default: customers on the published address never see it');
    assert.match(out, /\/\^prev-\/\.test\(h\)/);
    assert.equal(addSampleNotice({ 'index.html': out }, slots)['index.html'], out, 'added once');
    const numbered = detectSlots(answered(SHOP, 'You asked: x\nThe person answered in their own words: +34 612 345 678'));
    assert.equal(addSampleNotice({ 'index.html': 'x' }, numbered)['index.html'], 'x', 'no reminder when the maker gave a number');
    assert.match(withSlotNotes({ changed: 'A shop.' }, slots).changed, /^Orders go to a sample WhatsApp number \(\+1 202 555 0123\) until you tell me yours\. A shop\.$/, 'first, so the 400-character cut never removes it');
});

// ---- 3. must-know questions through the real worker, with no model call ------------------------------------------------------------

const ENV = { VIBE_PROXY_ENABLED: 'true', BACKEND_RULES_ENABLED: 'true', ...ON };
// streamed, so the result is read from the open stream (the callback route also gets stage reports)
const streamed = async (w, body) => {
    const text = await (await w.generate({ stream: true, ...body })).text();
    const events = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    const end = events.find((e) => e.type === 'question' || e.type === 'result' || e.type === 'error');
    return end?.type === 'question' ? { status: 'question', question: end.question } : end?.type === 'result' ? { status: 'ready', ...end } : { status: 'failed', ...end };
};
const ask = (prompt, env = ENV) => worker(FILE, async (w) => {
    const cb = await streamed(w, { prompt, ask: true });
    return { cb, calls: w.providerCalls.length, health: await w.health() };
}, env);

test('the worker asks the shop for its WhatsApp number before building, without calling the model', async () => {
    const r = await ask(SHOP);
    assert.equal(r.cb.status, 'question');
    assert.match(r.cb.question.question, /WhatsApp number/);
    assert.equal(r.calls, 0);
    assert.deepEqual([r.health.shared, r.health.slots, r.health.flow], [true, true, true]);
});

test('the worker asks the poll how voters identify themselves, and builds the habit tracker straight away', async () => {
    const poll = await ask(POLL);
    assert.equal(poll.cb.status, 'question');
    assert.match(poll.cb.question.question, /say who they are/);
    assert.deepEqual(poll.cb.question.options.map((o) => o.label), ['Just type a name (recommended)', 'Sign in with an emailed code']);
    const habit = await ask(HABIT);
    assert.equal(habit.cb.status, 'ready');
    assert.equal(habit.calls, 1);
});

test('with the switches off nothing is asked and nothing changes', async () => {
    const r = await ask(SHOP, { VIBE_PROXY_ENABLED: 'true', BACKEND_RULES_ENABLED: 'true' });
    assert.equal(r.cb.status, 'ready');
    assert.equal(r.calls, 1);
});

test('the answered poll ("just type a name") is built with the group rules and the honest note', async () => {
    const words = answered(POLL, 'You asked: How should people say who they are when they vote?\nThe person chose: Just type a name (recommended) (Fast for everyone. Anyone with the link can vote under any name.)');
    const r = await worker(reply(GUEST_APP), async (w) => {
        const cb = await streamed(w, { prompt: words, ask: false, notes: true });
        return { cb, system: w.providerCalls[0].messages[0].content };
    }, ENV);
    assert.equal(r.cb.status, 'ready');
    assert.match(r.system, /THIS REQUEST IS SHARED BY A GROUP/);
    assert.match(r.cb.notes?.changed || '', /anyone with the link can add things or vote under any name/);
});

// ---- 4. the main-flow check, in a real headless browser -----------------------------------------------------------------------------

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
let hasPuppeteer = true;
try { await import('puppeteer-core'); } catch { hasPuppeteer = false; }
const real = (n, f) => test(n, { skip: CHROME && hasPuppeteer ? false : 'needs Chrome and puppeteer-core' }, f);
const runVibe = (files) => withEnv({ SHARED_APPS_ENABLED: 'true' }, () => filesForRun(files, { vibe: true }));

const HABIT_APP = `<!doctype html><html><body><h1>Habits</h1><input id="h" placeholder="New habit"><button id="add">Add habit</button><ul id="l"></ul>
<script>var k='habits';function load(){return JSON.parse(localStorage.getItem(k)||'[]')}function draw(){var l=document.getElementById('l');l.innerHTML='';load().forEach(function(x){var li=document.createElement('li');li.textContent=x.name+' - streak '+x.streak;l.appendChild(li)})}
document.getElementById('add').onclick=function(){var v=document.getElementById('h').value.trim();if(!v)return;var a=load();a.push({name:v,streak:0});localStorage.setItem(k,JSON.stringify(a));document.getElementById('h').value='';draw()};draw();</script></body></html>`;

real('habit tracker: an entry added in the browser is still there after a reload', async () => {
    const files = { 'index.html': HABIT_APP };
    assert.equal(flowKind(files), 'persist');
    const r = await flowCheck(files, { kind: 'persist', chrome: CHROME });
    assert.deepEqual([r.ran, r.passed, r.code], [true, true, 'kept_after_reload']);
    const forgetful = await flowCheck({ 'index.html': HABIT_APP.replace(/localStorage\.setItem\(k,JSON\.stringify\(a\)\);/, 'window.__mem=a;').replace("JSON.parse(localStorage.getItem(k)||'[]')", "(window.__mem||[])") }, { kind: 'persist', chrome: CHROME });
    assert.deepEqual([forgetful.passed, forgetful.code], [false, 'lost_after_reload']);
});

real('team poll: a second visitor sees the first visitor\'s vote; an owner-only poll is caught', async () => {
    const spec = await withEnv({ SHARED_APPS_ENABLED: 'true' }, () => parseSchemaFile(GROUP_REFERENCE_SCHEMA).spec);
    const files = await runVibe(GUEST_APP);
    assert.equal(flowKind(GUEST_APP, { spec }), 'shared');
    const r = await flowCheck(files, { kind: 'shared', spec, chrome: CHROME });
    assert.deepEqual([r.ran, r.passed, r.code], [true, true, 'second_visitor_sees']);
    const ownerSpec = parseSchemaFile(GROUP_REFERENCE_SCHEMA.replace('guest', 'owner')).spec;
    const ownerFiles = await runVibe({ ...GUEST_APP, 'vibe.schema.json': GROUP_REFERENCE_SCHEMA.replace('guest', 'owner') });
    const o = await flowCheck(ownerFiles, { kind: 'shared', spec: { tables: { ...ownerSpec.tables, results: { access: 'public_read', columns: {} } } }, chrome: CHROME });
    assert.equal(o.passed === true, false, 'private votes never pass as shared');
});

const SHOP_FORM = (n) => `<!doctype html><html><body><button class="add-btn" type="button">Add</button><form id="f"><input id="customerName" required><button id="go" type="submit">Open WhatsApp</button></form><p id="s"></p>
<script>const WHATSAPP_NUMBER='${n}';var c=0;document.querySelector('.add-btn').onclick=function(){c++};document.getElementById('f').addEventListener('submit',function(e){e.preventDefault();if(c<1){document.getElementById('s').textContent='Add an item';return}
var a=document.createElement('a');a.href='https://wa.me/'+WHATSAPP_NUMBER+'?text='+encodeURIComponent('Order x'+c+' for '+document.getElementById('customerName').value);a.target='_blank';a.rel='noopener';a.click()});</script></body></html>`;

real('WhatsApp shop built on the box (16 Dec run): a link made in code and clicked off the page is still seen', async () => {
    const r = await flowCheck({ 'index.html': SHOP_FORM('447700900123') }, { kind: 'whatsapp', expectNumber: '447700900123', chrome: CHROME });
    assert.deepEqual([r.passed, r.code, r.number], [true, 'whatsapp_link_ok', '447700900123']);
});

real('WhatsApp shop: the order builds a wa.me link to the shop\'s number with the order text; the localStorage shop fails', async () => {
    const good = await flowCheck({ 'index.html': shopGood('34612345678') }, { kind: 'whatsapp', expectNumber: '34612345678', chrome: CHROME });
    assert.deepEqual([good.ran, good.passed, good.code, good.number], [true, true, 'whatsapp_link_ok', '34612345678']);
    const bad = await flowCheck({ 'index.html': SHOP_BAD }, { kind: 'whatsapp', expectNumber: SAMPLE_WHATSAPP, chrome: CHROME });
    assert.equal(bad.passed === true, false);
});

test('the notes say what the automatic check did, and say so when it could not run', () => {
    const ok = withFlowNote({ unchecked: 'Try it on your phone.' }, { kind: 'persist', ran: true, passed: true, code: 'kept_after_reload' }, HABIT);
    assert.match(ok.unchecked, /^Checked automatically in a test browser: an entry was added and was still there after reloading the page\. Try it on your phone\.$/);
    const none = withFlowNote({}, { kind: 'whatsapp', ran: false, passed: null, code: 'no_browser' }, SHOP);
    assert.match(none.unchecked, /could not run this time, so nothing was tried automatically/);
    const wa = withFlowNote({}, { kind: 'whatsapp', ran: true, passed: true, code: 'whatsapp_link_ok', number: '34612345678' }, SHOP);
    assert.match(wa.unchecked, /WhatsApp link to \+34612345678 with the order text filled in\. WhatsApp itself was not opened\./);
    assert.deepEqual(readWhatsAppUrl('https://wa.me/34612345678?text=Hi'), { digits: '34612345678', text: 'Hi' });
    assert.deepEqual(readWhatsAppUrl('https://api.whatsapp.com/send?phone=34612345678&text=Hi'), { digits: '34612345678', text: 'Hi' });
});

test('the in-memory store keeps the platform\'s rules: owner rows are private, guest rows are seen by everyone', () => {
    const spec = { tables: { mine: { access: 'owner' }, votes: { access: 'guest' } } };
    const s = createFlowStore(spec);
    s.handle('a', { op: 'insert', table: 'mine', rows: { v: 1 } });
    s.handle('a', { op: 'insert', table: 'votes', rows: { v: 1 } });
    assert.equal(s.handle('b', { op: 'select', table: 'mine' }).rows.length, 0);
    assert.equal(s.handle('b', { op: 'select', table: 'votes' }).rows.length, 1);
    assert.equal(s.handle('b', { op: 'select', table: 'votes' }).rows[0].user_id, null);
});

test('buildextras: the poll records the voter identity and the shop the number mode', () => withEnv(ON, () => {
    const poll = createBuildExtras({ words: POLL, ask: true, vibeOn: true, backendOn: true });
    assert.ok(poll.question);
    assert.deepEqual(poll.planOptions, { shared: true, identity: 'name' });
    const shop = createBuildExtras({ words: SHOP, ask: false, vibeOn: true, backendOn: true });
    assert.equal(shop.question, null);
    assert.equal(shop.finish({ 'index.html': '<body></body>' })['index.html'].includes(SAMPLE_NOTICE_ID), true);
    assert.deepEqual(shop.record(), { whatsapp: 'sample' });
}));

test('the typed-name note is only added in a language we have it in, never as English inside another language', () => {
    const notes = (lang) => withSlotNotes({ changed: 'X.' }, { lang, poll: { identity: 'name' } }).changed;
    assert.match(notes('en'), /^People type a name: anyone with the link can add things or vote under any name\. X\.$/);
    assert.match(notes(undefined), /anyone with the link can add things or vote/);
    assert.match(notes('es'), /cualquiera con el enlace puede añadir cosas o votar/);
    assert.equal(notes('ru'), 'X.');
    assert.equal(notes('hi'), 'X.');
});
