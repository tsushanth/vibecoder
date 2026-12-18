// Check and repair (lib/checkloop.js): off by default, hard limits on money and time, and it can only improve a build.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkAndRepair, createDayLedger, isBetter, loopConfig, loopOutcome, parseChecklist, runChecklist } from '../lib/checkloop.js';
import { OpenRouterClient } from '../lib/llm.js';
import { APP, FILE, worker } from './collab/harness.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
let hasPuppeteer = true;
try { await import('puppeteer-core'); } catch { hasPuppeteer = false; }
const real = (n, f) => test(n, { skip: CHROME && hasPuppeteer ? false : 'needs Chrome and puppeteer-core' }, f);

const ON = loopConfig({ CHECK_LOOP_ENABLED: 'true' });
const LIST = JSON.stringify({ checks: [{ requirement: 'go says ok', steps: [{ do: 'click', target: '#b' }, { expect: 'text', target: '#o', contains: 'ok' }] }, { requirement: 'a title', steps: [{ expect: 'visible', target: '#b' }] }] });
const edit = (find, replace) => `<edit path="index.html">\n<find>\n${find}\n</find>\n<replace>\n${replace}\n</replace>\n</edit>`;
const FIXED = edit('<title>t</title>', '<title>fixed</title>');
const FAIL = { status: 'fail', detail: 'saw x' }, PASS = { status: 'pass' };

/** A model that answers in order, and a browser that gives the listed results in order. */
function loop({ replies = [LIST, FIXED], runs = [[FAIL, PASS], [FAIL], [PASS, PASS]], config = ON, extra = {}, spentToday = 0 } = {}) {
    const calls = [];
    const llm = { dailyBudgetUsd: 3, spentToday, chat: async (a) => { calls.push(a); const r = replies[calls.length - 1]; if (r instanceof Error) throw r; return { text: r, costUsd: 0.002 }; } };
    let n = 0;
    const files = { 'index.html': APP };
    return checkAndRepair({ prompt: 'a go button that says ok', files, llm, rules: 'R', check: async () => ({ ok: true }), config, run: async () => runs[n++] ?? null, ...extra }).then((r) => ({ ...r, calls, input: files }));
}

test('off unless the switch is exactly "true"; the limits are bounded', () => {
    for (const v of [undefined, '', '1', 'TRUE', 'yes']) assert.equal(loopConfig({ CHECK_LOOP_ENABLED: v }).enabled, false);
    assert.equal(ON.enabled, true); assert.equal(ON.maxUsd, 0.03); assert.equal(ON.maxMs, 120000);
    const wild = loopConfig({ CHECK_LOOP_MAX_USD: '99', CHECK_LOOP_MAX_MS: '1e9', CHECK_LOOP_PRICE_OUT: 'x', CHECK_LOOP_DAILY_USD: '' });
    assert.equal(wild.maxUsd, 0.5); assert.equal(wild.maxMs, 300000); assert.equal(wild.priceOut, 1.2); assert.equal(wild.dailyUsd, 1);
});

test('only checks that can be run are kept', () => {
    assert.equal(parseChecklist(`here:\n\`\`\`json\n${LIST}\n\`\`\``).length, 2);
    for (const bad of ['', 'no', '{', '{"checks":5}', '{"checks":[{"requirement":"x","steps":[{"do":"click","target":"#a"}]}]}', '{"checks":[{"requirement":"x","steps":[{"do":"eval","code":"1"},{"expect":"visible","target":"#a"}]}]}', '{"checks":[{"steps":[{"expect":"visible","target":"#a"}]}]}']) assert.deepEqual(parseChecklist(bad), [], bad);
    assert.equal(parseChecklist(JSON.stringify({ checks: Array(20).fill({ requirement: 'r', steps: [{ expect: 'visible', target: '#a' }] }) }), 6).length, 6);
});

test('expectations written the ways models write them are read', () => {
    const steps = [{ do: 'expect', target: '#a', contains: 'x' }, { do: 'expect', target: '#a', notText: 'y' }, { do: 'expect', target: '#a', text: 'z' }, { do: 'expect', target: '#a' }, { do: 'expect', target: '#a', visible: false }, { do: 'expect', target: 'li', min: 2 }, { expect: 'notText', target: '#a', text: 'w' }];
    const [check] = parseChecklist(JSON.stringify({ checks: [{ requirement: 'r', steps }] }));
    assert.deepEqual(check.steps.map((s) => [s.expect, s.contains ?? s.min ?? '']), [['text', 'x'], ['notText', 'y'], ['text', 'z'], ['visible', ''], ['hidden', ''], ['count', 2], ['notText', 'w']]);
});

test('words copied from the source are looked for as they show', () => {
    const [c] = parseChecklist(JSON.stringify({ checks: [{ requirement: 'r', steps: [{ expect: 'text', contains: 'Cut &amp; finish &lt;3 &amp;lt;' }] }] }));
    assert.equal(c.steps[0].contains, 'Cut & finish <3 &lt;');
});

test('a repair replaces the build only when nothing that passed is lost and fewer checks fail', () => {
    assert.equal(isBetter([FAIL, PASS], [PASS, PASS]), true);
    assert.equal(isBetter([FAIL, PASS], [PASS, FAIL]), false);
    assert.equal(isBetter([FAIL, PASS], [PASS, { status: 'unclear' }]), false);
    assert.equal(isBetter([FAIL, PASS], [FAIL, PASS]), false);
    assert.equal(isBetter([FAIL, PASS], [{ status: 'unclear' }, PASS]), false); // a check that stopped working proves nothing
    assert.equal(isBetter([FAIL, { status: 'unclear' }], [PASS, FAIL]), false);
});

test('a failed check gets one repair, and the better app is handed over', async () => {
    const r = await loop();
    assert.equal(r.report.repair, 'adopted'); assert.match(r.files['index.html'], /<title>fixed<\/title>/); assert.equal(r.calls.length, 2);
    assert.deepEqual([r.report.checks, r.report.failed, r.report.after.failed], [2, 1, 0]);
    assert.ok(Math.abs(r.report.costUsd - 0.004) < 1e-9);
    assert.equal(JSON.stringify(loopOutcome(r.report)).includes('go button'), false);
});

test('nothing failed: one call, the build as it was', async () => {
    const r = await loop({ runs: [[PASS, PASS]] });
    assert.equal(r.files, r.input); assert.equal(r.calls.length, 1); assert.equal(r.report.repair, 'none');
});

test('a failure that does not happen twice is not repaired', async () => {
    const r = await loop({ runs: [[FAIL, PASS], [PASS]] });
    assert.equal(r.calls.length, 1); assert.deepEqual([r.report.failed, r.report.unclear], [0, 1]);
});

test('the repair is refused when it fails the normal checks, the safety scan, or is no better; NO_CHANGE changes nothing', async () => {
    for (const [extra, runs, replies, repair] of [
        [{ check: async () => ({ ok: false, problems: ['x'] }) }, undefined, undefined, 'rejected_checks'],
        [{ scan: async () => ({ ok: false, problems: ['x'] }) }, undefined, undefined, 'rejected_checks'],
        [{}, [[FAIL, PASS], [FAIL], [PASS, FAIL]], undefined, 'rejected_not_better'],
        [{}, undefined, [LIST, 'NO_CHANGE'], 'no_change'],
        [{}, undefined, [LIST, FILE], 'no_change'], // whole files are not a repair
        [{}, undefined, [LIST, edit('<title>nowhere</title>', 'x')], 'rejected_edits'],
        [{}, undefined, [LIST, edit('<title>t</title>', '<title>t</title>')], 'no_change'],
    ]) {
        const r = await loop({ extra, ...(runs && { runs }), ...(replies && { replies }) });
        assert.equal(r.report.repair, repair); assert.equal(r.files, r.input);
    }
});

test('anything going wrong leaves the build as it was', async () => {
    for (const [opts, stop] of [
        [{ replies: ['no json'] }, 'no_checklist'],
        [{ replies: [new Error('boom')] }, 'provider_error'],
        [{ replies: [LIST, new Error('boom')] }, 'provider_error'],
        [{ runs: [null] }, 'no_browser'],
        [{ extra: { run: async () => { throw new Error('browser died'); } } }, 'error'],
        [{ extra: { files: { 'index.html': 'x'.repeat(100_000) } } }, 'too_large'],
        [{ spentToday: 2.5 }, 'daily_budget'],
    ]) {
        const r = await loop(opts);
        assert.equal(r.report.stop, stop); assert.notEqual(r.report.repair, 'adopted');
    }
});

test('money: every call is cut to what is affordable at the listed price, which the provider is held to', async () => {
    const r = await loop();
    const [first, second] = r.calls;
    for (const c of r.calls) {
        assert.equal(c.maxAttempts, 1); assert.equal(c.breaker, false); assert.equal(c.model, ON.model);
        assert.deepEqual(c.extra.provider, { max_price: { prompt: 0.2, completion: 1.2 } });
        const input = Buffer.byteLength(c.messages.map((m) => m.content).join('')) / 2.5;
        assert.ok((input * 0.2 + c.maxTokens * 1.2) / 1e6 <= ON.maxUsd);
    }
    assert.ok(first.maxTokens <= 4000 && second.maxTokens <= 8000);
});

test('money: too little for a call means no call; a failed call is counted at its longest price', async () => {
    const poor = await loop({ config: { ...ON, maxUsd: 0.001 } });
    assert.equal(poor.calls.length, 0); assert.equal(poor.report.stop, 'cost_cap');
    const halfway = await loop({ config: { ...ON, maxUsd: 0.0044 } });
    assert.equal(halfway.report.stop, 'cost_cap'); assert.equal(halfway.report.repair, 'skipped'); assert.equal(halfway.calls.length, 1);
    const lost = await loop({ replies: [new Error('socket hang up')] });
    assert.ok(lost.report.costUsd > 0.004 && lost.report.costUsd <= ON.maxUsd);
    const refused = await loop({ replies: [Object.assign(new Error('HTTP 404'), { status: 404 })] });
    assert.equal(refused.report.costUsd, 0);
});

test('money: the day has a limit of its own', async () => {
    const ledger = createDayLedger({ now: () => 0 });
    ledger.add(0.999);
    const r = await loop({ extra: { ledger } });
    assert.equal(r.report.stop, 'daily_cap'); assert.equal(r.calls.length, 0);
});

test('time: no call is started that cannot finish within the limit, and none runs past the build', async () => {
    const late = await loop({ extra: { deadline: Date.now() + 5000 } });
    assert.equal(late.calls.length, 0); assert.equal(late.report.stop, 'time_cap');
    const before = Date.now();
    const r = await loop({ config: { ...ON, maxMs: 60_000 }, extra: { deadline: Date.now() + 900_000 } });
    for (const c of r.calls) assert.ok(c.deadline <= before + 61_000);
});

test('the model client: one try when asked, no mark against the model, extra fields sent', async () => {
    const bodies = [];
    const llm = new OpenRouterClient({ apiKey: 'k', breakerFailures: 1, sleep: async () => {}, fetchImpl: async (_u, o) => { bodies.push(JSON.parse(o.body)); return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { cost: 0.01 } }) }; } });
    const e = await llm.chat({ model: 'm', messages: [], maxTokens: 100, maxAttempts: 1, breaker: false, extra: { reasoning: { effort: 'low' } } }).catch((x) => x);
    assert.equal(bodies.length, 1); assert.equal(e.costUsd, 0.01); assert.equal(llm.isOpen('m'), false);
    assert.deepEqual(bodies[0].reasoning, { effort: 'low' }); assert.equal(bodies[0].max_tokens, 100);
    await llm.chat({ model: 'm', messages: [] }).catch(() => {});
    assert.equal(bodies.length, 4); assert.equal(llm.isOpen('m'), true); // as before for a build's own calls
});

const page = (body, script) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>t</title></head><body>${body}<script>${script}</script></body></html>`;
const TIMER = page('<input id="min" type="number" value="25"><button id="save">Save settings</button><div id="clock">25:00</div><ul id="list"></ul><input id="item"><button id="add">Add</button><div id="panel" hidden>p</div><button id="open">Open</button>', `
const clock=document.getElementById('clock'),list=document.getElementById('list');
const draw=()=>{list.innerHTML=JSON.parse(localStorage.getItem('l')||'[]').map(x=>'<li>'+x+'</li>').join('')};draw();
document.getElementById('save').onclick=()=>{const s={focus:document.getElementById('min').value};clock.textContent=String(s.minutes*1).padStart(2,'0')+':00'};
document.getElementById('add').onclick=()=>{const a=JSON.parse(localStorage.getItem('l')||'[]');a.push(document.getElementById('item').value);localStorage.setItem('l',JSON.stringify(a));draw()};
document.getElementById('open').onclick=()=>{document.getElementById('panel').hidden=false};`);

real('in a real browser: what works passes, a broken value fails, what the check cannot use is unclear', async () => {
    const checks = parseChecklist(JSON.stringify({ checks: [
        { requirement: 'items are saved', steps: [{ do: 'type', target: '#item', value: 'milk' }, { do: 'click', text: 'add' }, { do: 'reload' }, { expect: 'text', target: '#list', contains: 'Milk' }, { expect: 'count', target: '#list li', min: 1 }] },
        { requirement: 'the focus time can be changed', steps: [{ do: 'type', target: '#min', value: '5' }, { do: 'click', text: 'Save settings' }, { expect: 'text', target: '#clock', contains: '05:00' }] },
        { requirement: 'a panel opens', steps: [{ expect: 'hidden', target: '#panel' }, { do: 'click', target: '#open' }, { expect: 'visible', target: '#panel' }, { expect: 'changes', target: '#panel' }] },
        { requirement: 'each check starts empty', steps: [{ expect: 'count', target: '#list li', min: 0 }, { expect: 'notText', target: '#list', contains: 'milk' }] },
        { requirement: 'an export button', steps: [{ expect: 'visible', target: '#export' }] },
        { requirement: 'a wrong selector', steps: [{ do: 'click', target: '#nothing' }, { expect: 'visible', target: '#open' }] },
        { requirement: 'a selector that is not css', steps: [{ expect: 'text', target: ':::', contains: 'x' }] },
    ] }), 10);
    const got = await runChecklist({ 'index.html': TIMER }, checks, { chrome: CHROME });
    assert.deepEqual(got.map((r) => r.status), ['pass', 'fail', 'fail', 'pass', 'fail', 'unclear', 'unclear'], JSON.stringify(got));
    assert.match(got[1].detail, /NaN/);
    assert.match(got[2].detail, /changes/);
});

real('in a real browser: the run stops at the deadline', async () => {
    const checks = parseChecklist(JSON.stringify({ checks: Array(6).fill({ requirement: 'r', steps: [{ do: 'wait', ms: 3000 }, { expect: 'visible', target: 'body' }] }) }));
    const t = Date.now();
    const got = await runChecklist({ 'index.html': TIMER }, checks, { chrome: CHROME, deadline: Date.now() + 4000 });
    assert.ok(Date.now() - t < 9000); assert.equal(got.length, 6); assert.equal(got.at(-1).status, 'unclear');
});

real('in a real browser: a switch reads as checked, and the control in front is the one pressed', async () => {
    const app = page('<input type="checkbox" id="dark"><button aria-label="Delete note" id="card">x</button><div id="modal" hidden style="position:fixed;inset:0;background:#fff"><button id="yes">Delete note</button></div><p id="p">kept</p>', `
document.getElementById('card').onclick=()=>{document.getElementById('modal').hidden=false};
document.getElementById('yes').onclick=()=>{document.getElementById('p').textContent='gone';document.getElementById('modal').hidden=true};`);
    const checks = parseChecklist(JSON.stringify({ checks: [
        { requirement: 'a switch', steps: [{ do: 'click', target: '#dark' }, { expect: 'changes', target: '#dark' }, { expect: 'text', target: '#dark', contains: 'checked' }] },
        { requirement: 'delete after asking', steps: [{ do: 'click', text: 'Delete note' }, { do: 'click', text: 'Delete note' }, { expect: 'text', target: '#p', contains: 'gone' }] },
    ] }));
    const got = await runChecklist({ 'index.html': app }, checks, { chrome: CHROME });
    assert.deepEqual(got.map((r) => r.status), ['pass', 'pass'], JSON.stringify(got));
});

test('no browser: nothing is claimed', async () => {
    assert.equal(await runChecklist({ 'index.html': APP }, [], { chrome: '' }), null);
});

test('worker: off by default, a build makes the one model call it made before and /health says off', async () => {
    await worker(FILE, async (w) => {
        assert.deepEqual((await w.health()).checkLoop, { enabled: false });
        await w.generate({ callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        assert.equal((await w.called()).status, 'ready');
        assert.equal(w.providerCalls.length, 1);
        // #422: the real stages went to the progress route, in order, and never as the build-complete callback.
        for (let i = 0; i < 40 && w.progressCalls.length < 2; i++) await new Promise((r) => setTimeout(r, 50)); // posts are fire-and-forget
        assert.deepEqual(w.progressCalls.map((c) => c.stage), ['generating', 'checking']);
        assert.deepEqual(w.progressCalls.map((c) => c.seq), [1, 2]);
    });
});

real('worker: switched on, a build is checked, repaired and delivered, and the outcome line carries the numbers', async () => {
    const list = JSON.stringify({ checks: [{ requirement: 'a done label', steps: [{ do: 'click', target: '#b' }, { expect: 'text', target: '#o', contains: 'done' }] }] });
    const repaired = edit("textContent='ok'", "textContent='done'");
    await worker([FILE, list, repaired], async (w) => {
        assert.equal((await w.health()).checkLoop.enabled, true);
        await w.generate({ callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        const done = await w.called();
        assert.equal(done.status, 'ready'); assert.equal(w.providerCalls.length, 3);
        assert.equal(w.providerCalls[0].provider, undefined); assert.ok(w.providerCalls[1].provider.max_price);
        const line = w.log().split('\n').find((l) => l.includes('build_outcome'));
        assert.equal(JSON.parse(line).checkLoop.repair, 'adopted', line);
    }, { CHECK_LOOP_ENABLED: 'true', CHROME_PATH: CHROME });
});
