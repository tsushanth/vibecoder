// The self-test (lib/selftest.js): phone size, two visitors for shared apps, a main and a second action, one repair, and an honest
// list of what could not be tried. Browser tests need Chrome and puppeteer-core, like test/vibe/sharedapps.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runSelfTest, selfTestBuild, repairOnce, untestedFor, requestLanguage, selfTestOn, selfTestRecord, repairMessages, STATUSES } from '../lib/selftest.js';
import { GROUP_REFERENCE_HTML, GROUP_REFERENCE_SCHEMA } from '../lib/sharedapps.js';
import { parseSchemaFile } from '../lib/dataschema.js';
import { filesForRun } from '../lib/browsercheck.js';
import { createBuildExtras } from '../lib/buildextras.js';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
let hasPuppeteer = true;
try { await import('puppeteer-core'); } catch { hasPuppeteer = false; }
const real = (n, f) => test(n, { skip: CHROME && hasPuppeteer ? false : 'needs Chrome and puppeteer-core' }, f);
const withEnv = async (vars, fn) => { const old = {}; for (const k of Object.keys(vars)) { old[k] = process.env[k]; process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k of Object.keys(vars)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } } };
const status = (r) => Object.fromEntries(r.items.map((i) => [i.id, `${i.status}:${i.code}`]));
const plain = (f) => f;

// a habit tracker that saves in localStorage, with a "Done" button and a delete button per habit
const HABIT = ({ saveDone = true, wide = false } = {}) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body>
<h1>Habits</h1>${wide ? '<div style="width:900px">wide banner</div>' : ''}<input id="h" placeholder="New habit"><button id="add">Add habit</button><ul id="l"></ul>
<script>var k='habits';function load(){return JSON.parse(localStorage.getItem(k)||'[]')}function save(a){localStorage.setItem(k,JSON.stringify(a))}
function draw(){var l=document.getElementById('l');l.innerHTML='';load().forEach(function(x,i){var li=document.createElement('li');var s=document.createElement('span');s.textContent=x.name+(x.done?' (done today)':'');li.appendChild(s);
var d=document.createElement('button');d.textContent='Done';d.onclick=function(){var a=load();a[i].done=!a[i].done;${saveDone ? 'save(a);' : 'window.__mem=a;'}s.textContent=a[i].name+(a[i].done?' (done today)':'');s.className=a[i].done?'done':''};li.appendChild(d);
var r=document.createElement('button');r.textContent='Delete';r.onclick=function(){if(!confirm('Delete?'))return;var a=load();a.splice(i,1);save(a);draw()};li.appendChild(r);l.appendChild(li)})}
document.getElementById('add').onclick=function(){var v=document.getElementById('h').value.trim();if(!v)return;var a=load();a.push({name:v,done:false});save(a);document.getElementById('h').value='';draw()};draw();</script></body></html>`;

real('habit tracker at phone size: opens, fits, keeps an entry after a reload and keeps it marked done', async () => {
    const r = await runSelfTest({ 'index.html': HABIT() }, { kind: 'persist', chrome: CHROME });
    assert.equal(r.ran, true);
    assert.deepEqual(status(r), { opens: 'passed:opens_ok', fits: 'passed:fits_phone', main: 'passed:kept_after_reload', second: 'passed:toggle_kept' });
});

real('a "done" mark that is not saved fails the second action; a page wider than the phone fails "fits"', async () => {
    const r = await runSelfTest({ 'index.html': HABIT({ saveDone: false, wide: true }) }, { kind: 'persist', chrome: CHROME });
    assert.equal(status(r).second, 'failed:toggle_lost');
    assert.equal(status(r).fits, 'failed:too_wide');
    assert.equal(status(r).main, 'passed:kept_after_reload');
});

real('a page that throws on load fails "opens" with the error', async () => {
    const r = await runSelfTest({ 'index.html': '<!doctype html><body><p>Hi</p><script>undefinedThing.go()</script></body>' }, { kind: null, chrome: CHROME });
    assert.equal(r.items.find((i) => i.id === 'opens').status, 'failed');
    assert.match(r.items.find((i) => i.id === 'opens').detail, /undefinedThing/);
});

real('team poll: two separate visitors at phone size see each other\'s votes both ways', async () => {
    const spec = await withEnv({ SHARED_APPS_ENABLED: 'true' }, () => parseSchemaFile(GROUP_REFERENCE_SCHEMA).spec);
    const files = await withEnv({ SHARED_APPS_ENABLED: 'true' }, () => filesForRun({ 'index.html': GROUP_REFERENCE_HTML, 'vibe.schema.json': GROUP_REFERENCE_SCHEMA }, { vibe: true }));
    const r = await runSelfTest(files, { kind: 'shared', spec, chrome: CHROME });
    assert.equal(status(r).main, 'passed:second_visitor_sees');
    assert.equal(status(r).second, 'passed:both_ways');
});

const SHOP = (n) => `<!doctype html><html><body><h1>Bakery</h1><p id="c">Cart: 0</p><button class="add" type="button">Add bread</button><input id="name" placeholder="Your name"><button id="go">Order on WhatsApp</button>
<script>var c=0;document.querySelector('.add').onclick=function(){c++;document.getElementById('c').textContent='Cart: '+c};document.getElementById('go').onclick=function(){if(!c)return;window.open('https://wa.me/${n}?text='+encodeURIComponent('Bread x'+c+' for '+document.getElementById('name').value))}</script></body></html>`;

real('WhatsApp shop: the order link goes to the shop\'s number, and the cart changes when an item is added', async () => {
    const r = await runSelfTest({ 'index.html': SHOP('34612345678') }, { kind: 'whatsapp', expectNumber: '34612345678', chrome: CHROME });
    assert.equal(status(r).main, 'passed:whatsapp_link_ok');
    assert.equal(status(r).second, 'passed:cart_changes');
    const wrong = await runSelfTest({ 'index.html': SHOP('15550000000') }, { kind: 'whatsapp', expectNumber: '34612345678', chrome: CHROME });
    assert.equal(status(wrong).main, 'failed:whatsapp_wrong_number');
});

const GAME = `<!doctype html><html><body><canvas id="c" width="300" height="300"></canvas><button id="start">Start</button><button id="left">Left</button><p id="s">Score: 0</p>
<script>var x=10,run=false,ctx=document.getElementById('c').getContext('2d');function draw(){ctx.fillStyle='#fff';ctx.fillRect(0,0,300,300);ctx.fillStyle='#000';ctx.fillRect(x,50,10,10)}draw();
document.getElementById('start').onclick=function(){run=true;x+=20;draw()};document.getElementById('left').onclick=function(){x=Math.max(0,x-10);draw();document.getElementById('s').textContent='Score: '+x}</script></body></html>`;

real('a game (no data): the controls respond on a phone-sized screen; a control that throws fails', async () => {
    const r = await runSelfTest({ 'index.html': GAME }, { kind: null, chrome: CHROME });
    assert.equal(status(r).main, 'passed:controls_respond');
    assert.equal(status(r).second, 'passed:second_control_responds');
    const broken = await runSelfTest({ 'index.html': GAME.replace("x=Math.max(0,x-10);", 'nothing.here();') }, { kind: null, chrome: CHROME });
    assert.equal(status(broken).second, 'failed:error_on_press');
});

real('an AI helper whose history needs the AI reply is "not tested", never failed', async () => {
    const AI = `<!doctype html><body><input id="q"><button id="ask">Ask</button><ul id="h"></ul><script>var k='hist';function draw(){document.getElementById('h').innerHTML=JSON.parse(localStorage.getItem(k)||'[]').map(function(x){return '<li>'+x+'</li>'}).join('')}draw();
document.getElementById('ask').onclick=async function(){var q=document.getElementById('q').value;try{await vibe.ai.ask(q);var a=JSON.parse(localStorage.getItem(k)||'[]');a.push(q);localStorage.setItem(k,JSON.stringify(a));draw()}catch(e){}}</script></body>`;
    const r = await runSelfTest({ 'index.html': AI }, { kind: 'persist', usesAi: true, chrome: CHROME });
    assert.equal(status(r).main, 'not_tested:needs_ai_reply');
});

// An app like the box builds: "+ Add" opens a form and clears it, suggestion chips fill the form afresh, the list in localStorage
// shows the habit's name only, and a summary above the form shows what was typed until the page is reloaded.
const CLEARING = `<!doctype html><body><button id="open" type="button">+ Add a habit</button>
<section id="ed" style="display:none"><form id="f" novalidate><input id="n" required><button type="submit">Save habit</button></form>
<div><button type="button" class="chip">Drink water</button><button type="button" class="chip">Read</button></div></section>
<p id="sum"></p><ul id="l"></ul><script>
const load = () => JSON.parse(localStorage.getItem('h') || '[]');
const draw = () => { document.getElementById('l').innerHTML = load().map((h) => '<li>' + h.name + ' · daily <button type="button" data-i="' + h.id + '" aria-pressed="' + !!h.done + '">Mark done</button></li>').join(''); };
document.getElementById('open').onclick = () => { document.getElementById('ed').style.display = 'block'; document.getElementById('f').reset(); };
document.querySelectorAll('.chip').forEach((c) => c.onclick = () => { document.getElementById('f').reset(); document.getElementById('n').value = c.textContent; });
document.getElementById('f').onsubmit = (e) => { e.preventDefault(); const name = document.getElementById('n').value.trim(); if (!name) return; localStorage.setItem('h', JSON.stringify([...load(), { id: Date.now(), name, done: false }])); document.getElementById('sum').textContent = 'Added: ' + name; draw(); };
document.getElementById('l').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; localStorage.setItem('h', JSON.stringify(load().map((h) => String(h.id) === b.dataset.i ? { ...h, done: !h.done } : h))); draw(); };
draw();
</script></body>`;

test('an add button that clears its form, a chip that fills it, a list that shows another value than the typed name: still tested truly', { skip: !CHROME }, async () => {
    const r = await runSelfTest({ 'index.html': CLEARING }, { kind: 'persist', chrome: CHROME });
    assert.equal(r.items.find((i) => i.id === 'main').code, 'kept_after_reload');
    assert.equal(r.items.find((i) => i.id === 'second').code, 'toggle_kept');
});

test('the couldn\'t-test list follows what the app uses', () => {
    const code = `vibe.auth.requestCode(e); vibe.pay.checkout({}); location.href='https://wa.me/1?text=x'; vibe.ai.ask('x'); vibe.notify.send({}); vibe.api('x', {}); navigator.geolocation.getCurrentPosition(f); 'mailto:a@b.c'`;
    assert.deepEqual(untestedFor({ 'index.html': `<script>${code}</script>`, 'vibe.jobs.json': '{}' }, { kind: 'shared' }),
        ['email_codes', 'payments', 'whatsapp_delivery', 'notifications', 'ai_replies', 'outside_data', 'device_features', 'later_jobs', 'real_phones', 'email_or_sms']);
    assert.deepEqual(untestedFor({ 'index.html': HABIT() }, { kind: 'persist' }), []);
    assert.deepEqual(untestedFor({ 'index.html': '<p>x</p>', 'vibe.js': 'vibe.pay vibe.ai.ask(' }), [], 'the platform SDK itself does not count');
});

test('the request language is given only when it can be told', () => {
    assert.equal(requestLanguage('a habit tracker with daily streaks that saves my data'), 'en');
    assert.equal(requestLanguage('una app de inventario para mi pequeña ferretería, con productos y stock'), 'es');
    assert.equal(requestLanguage('список покупок для всей семьи'), 'ru');
    assert.equal(requestLanguage('Quiz games'), null);
});

test('the switch is off unless exactly "true"', () => {
    assert.equal(selfTestOn({}), false);
    assert.equal(selfTestOn({ SELF_TEST_ENABLED: 'TRUE' }), false);
    assert.equal(selfTestOn({ SELF_TEST_ENABLED: 'true' }), true);
});

// ---- the repair, with a stand-in model and stand-in runs (no browser)
const failedReport = { v: 1, ran: true, kind: 'persist', items: [{ id: 'opens', status: 'passed', code: 'opens_ok' }, { id: 'fits', status: 'passed', code: 'fits_phone' }, { id: 'main', status: 'failed', code: 'lost_after_reload' }, { id: 'second', status: 'not_tested', code: 'no_second_action' }] };
const fixedRun = { ran: true, items: [{ id: 'opens', status: 'passed', code: 'opens_ok' }, { id: 'fits', status: 'passed', code: 'fits_phone' }, { id: 'main', status: 'passed', code: 'kept_after_reload' }, { id: 'second', status: 'passed', code: 'toggle_kept' }] };
const FILES = { 'index.html': '<p>save(a)</p>' };
const EDIT = '<edit path="index.html">\n<find>\nsave(a)\n</find>\n<replace>\nsave(a);store(a)\n</replace>\n</edit>';
const llmSaying = (text, calls = []) => ({ chat: async (args) => { calls.push(args); return { text, costUsd: 0.002 }; } });
const ok = async () => ({ ok: true });

test('repair: one model call; adopted when the failed item now passes and nothing that passed broke', async () => {
    const calls = [];
    const r = await repairOnce({ files: FILES, report: failedReport, rerun: async () => fixedRun, llm: llmSaying(EDIT, calls), model: 'm', rules: 'RULES', prompt: 'habits', check: ok, deadline: Date.now() + 300000 });
    assert.equal(calls.length, 1);
    assert.match(calls[0].messages[1].content, /after reloading the page it was gone/);
    assert.equal(r.report.repair, 'adopted');
    assert.equal(r.files['index.html'], '<p>save(a);store(a)</p>');
    assert.deepEqual(status(r.report), { opens: 'passed:opens_ok', fits: 'passed:fits_phone', main: 'repaired:kept_after_reload', second: 'passed:toggle_kept' });
});

test('repair: the stall watch of the build goes with the repair call, and nothing extra without it', async () => {
    const calls = [];
    const watch = { firstMs: 45000, idleMs: 30000, retries: 1, tickMs: 1000 };
    await repairOnce({ files: FILES, report: failedReport, rerun: async () => fixedRun, llm: llmSaying(EDIT, calls), model: 'm', rules: '', prompt: '', check: ok, deadline: Date.now() + 300000, watch });
    await repairOnce({ files: FILES, report: failedReport, rerun: async () => fixedRun, llm: llmSaying(EDIT, calls), model: 'm', rules: '', prompt: '', check: ok, deadline: Date.now() + 300000 });
    assert.deepEqual(calls[0].watch, watch);
    assert.equal('watch' in calls[1], false);
});

test('repair: still failing, worse, rejected by the checks, NO_CHANGE, no time: the build stays and the item is not_repaired (or failed when not tried)', async () => {
    const still = await repairOnce({ files: FILES, report: failedReport, rerun: async () => failedReport, llm: llmSaying(EDIT), model: 'm', rules: '', prompt: '', check: ok, deadline: Date.now() + 300000 });
    assert.deepEqual([still.report.repair, still.files, status(still.report).main], ['rejected_not_better', FILES, 'not_repaired:lost_after_reload']);
    const worse = await repairOnce({ files: FILES, report: failedReport, rerun: async () => ({ ...fixedRun, items: fixedRun.items.map((i) => (i.id === 'opens' ? { ...i, status: 'failed', code: 'page_error' } : i)) }), llm: llmSaying(EDIT), model: 'm', rules: '', prompt: '', check: ok, deadline: Date.now() + 300000 });
    assert.deepEqual([worse.report.repair, worse.files], ['rejected_worse', FILES]);
    assert.equal(status(worse.report).opens, 'passed:opens_ok', 'what passed before is reported as it was for the kept build');
    const gated = await repairOnce({ files: FILES, report: failedReport, rerun: async () => fixedRun, llm: llmSaying(EDIT), model: 'm', rules: '', prompt: '', check: async () => ({ ok: false }), deadline: Date.now() + 300000 });
    assert.deepEqual([gated.report.repair, gated.files], ['rejected_checks', FILES]);
    const none = await repairOnce({ files: FILES, report: failedReport, rerun: async () => fixedRun, llm: llmSaying('NO_CHANGE'), model: 'm', rules: '', prompt: '', check: ok, deadline: Date.now() + 300000 });
    assert.deepEqual([none.report.repair, status(none.report).main], ['no_change', 'not_repaired:lost_after_reload']);
    const calls = [];
    const late = await repairOnce({ files: FILES, report: failedReport, rerun: async () => fixedRun, llm: llmSaying(EDIT, calls), model: 'm', rules: '', prompt: '', check: ok, deadline: Date.now() + 10000 });
    assert.deepEqual([late.report.repair, calls.length, status(late.report).main], ['no_time', 0, 'failed:lost_after_reload']);
    const err = await repairOnce({ files: FILES, report: failedReport, rerun: async () => fixedRun, llm: { chat: async () => { throw new Error('boom'); } }, model: 'm', rules: '', prompt: '', check: ok, deadline: Date.now() + 300000 });
    assert.deepEqual([err.report.repair, status(err.report).main], ['provider_error', 'not_repaired:lost_after_reload']);
});

test('nothing failed: no model call at all', async () => {
    const calls = [];
    const r = await repairOnce({ files: FILES, report: fixedRun, rerun: async () => fixedRun, llm: llmSaying(EDIT, calls), model: 'm', rules: '', prompt: '', check: ok, deadline: Date.now() + 300000 });
    assert.equal(calls.length, 0);
    assert.equal(r.report.repair, undefined);
});

test('selfTestBuild: the whole step with a stand-in run; a harness that cannot run says so and claims nothing', async () => {
    const r = await selfTestBuild({ files: { 'index.html': HABIT() }, forRun: plain, words: 'a habit tracker that saves my data', run: async () => fixedRun });
    assert.deepEqual([r.report.ran, r.report.kind, r.report.lang], [true, 'persist', 'en']);
    assert.ok(r.report.items.every((i) => STATUSES.includes(i.status)));
    const down = await selfTestBuild({ files: { 'index.html': GAME }, forRun: plain, words: 'a snake game', run: async () => ({ ran: false, code: 'no_browser', items: [] }) });
    assert.deepEqual([down.report.ran, down.report.code, down.report.items.length, down.report.kind], [false, 'no_browser', 0, 'controls']);
    assert.deepEqual(selfTestRecord(r.report).items, ['opens:passed:opens_ok', 'fits:passed:fits_phone', 'main:passed:kept_after_reload', 'second:passed:toggle_kept']);
});

test('repair messages describe the failure in plain terms and allow NO_CHANGE', () => {
    const m = repairMessages({ rules: 'R', prompt: 'p', files: FILES, failures: [{ code: 'too_wide', detail: '500px wider' }] });
    assert.match(m[0].content, /<edit path=/);
    assert.match(m[1].content, /scroll sideways \(500px wider\)/);
    assert.match(m[1].content, /NO_CHANGE/);
});

test('buildextras: with SELF_TEST_ENABLED the flow sentence is left out of the notes (the self-test list replaces it)', () => withEnv({ SELF_TEST_ENABLED: 'true', FLOW_CHECK_ENABLED: 'true' }, async () => {
    const x = createBuildExtras({ kind: 'generate', words: 'a habit tracker', vibeOn: true, backendOn: true });
    assert.equal(x.selfTestOn, true);
    const r = await x.selfTest({ files: { 'index.html': HABIT() }, forRun: plain, run: async () => fixedRun });
    assert.equal(r.report.ran, true);
    assert.equal(x.notes({ unchecked: 'No person has tried this app yet.' }).unchecked, 'No person has tried this app yet.');
    assert.equal(x.record().selfTest.items.length, 4);
    const tweak = createBuildExtras({ kind: 'tweak', words: 'make it blue', vibeOn: true, backendOn: true });
    assert.equal(tweak.selfTestOn, false, 'changes are not self-tested (yet)');
}));

// ---- through the real worker: a stand-in model writes a habit tracker whose "done" mark is lost, then the one repair fixes it
const { worker } = await import('./collab/harness.mjs');
const fileOf = (html) => `<file path="index.html">\n${html}\n</file>`;
const FIX = '<edit path="index.html">\n<find>\nwindow.__mem=a;\n</find>\n<replace>\nsave(a);\n</replace>\n</edit>';

real('worker: the self-test reports the failed "done" mark as repaired after one repair call, in the callback and the stream', async () => {
    const env = { SELF_TEST_ENABLED: 'true', CHROME_PATH: CHROME };
    const r = await worker([fileOf(HABIT({ saveDone: false })), FIX], async (w) => {
        await w.generate({ prompt: 'a habit tracker with a done button that saves my data', callbackUrl: w.callbackUrl, callbackSecret: 's', notes: true });
        const cb = await w.called();
        return { cb, calls: w.providerCalls.length, health: await w.health() };
    }, env);
    assert.equal(r.health.selfTest, true);
    assert.equal(r.cb.status, 'ready');
    assert.equal(r.calls, 2, 'the build and one repair');
    assert.equal(r.cb.selfTest.repair, 'adopted');
    assert.deepEqual(Object.fromEntries(r.cb.selfTest.items.map((i) => [i.id, i.status])), { opens: 'passed', fits: 'passed', main: 'passed', second: 'repaired' });
    assert.equal(r.cb.selfTest.lang, 'en');
});

test('worker: with the switch off nothing is self-tested and the callback has no selfTest', async () => {
    const r = await worker(fileOf(HABIT()), async (w) => {
        await w.generate({ prompt: 'a habit tracker', callbackUrl: w.callbackUrl, callbackSecret: 's' });
        return { cb: await w.called(), calls: w.providerCalls.length, health: await w.health() };
    }, { CHROME_PATH: CHROME || '' });
    assert.equal(r.health.selfTest, false);
    assert.equal(r.cb.selfTest, undefined);
    assert.equal(r.calls, 1);
});
