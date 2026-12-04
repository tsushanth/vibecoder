// Check and repair. After a build has passed the normal checks, one model call writes a short checklist of what the request
// asked for, the checklist is run in the headless browser, and checks that fail get one repair call. The repair is made as
// search-and-replace edits (lib/edits.js), and the repaired app is kept only if it passes the normal checks, breaks no check
// that passed, and fails fewer.
//
// Off unless CHECK_LOOP_ENABLED is exactly "true". It raises the cost of a build, so it has hard limits of its own:
//   - money per build (CHECK_LOOP_MAX_USD): each call's longest possible reply is cut to what is still affordable at the
//     listed price, and the provider is told not to route to a dearer one; a call that may have run but reported no cost is
//     counted at that longest possible price;
//   - time per build (CHECK_LOOP_MAX_MS), never beyond the build's own deadline;
//   - money per day (CHECK_LOOP_DAILY_USD), and it stands aside once most of the builder's daily budget is used.
// It can only improve a build or leave it as it was: every failure here hands the build back unchanged.
import { LAUNCH_ARGS, brokenOnScreen, serveFromMemory, CHECK_ORIGIN } from './browsercheck.js';
import { EDIT_FORMAT, applyEdits, parseEdits } from './edits.js';

const MAX_APP_BYTES = 90_000;
const REPAIR_TOKENS = 8000; // edits, not files: room for the reasoning and a handful of blocks
const REPAIR_TOKENS_LEAST = 2000;
const MAX_STEPS = 20;
const CHECK_TIMEOUT_MS = 12_000;
const FIND_MS = 1500;
const KEYS = new Set(['Enter', 'Escape', 'Tab', 'Backspace', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

const number = (v, fallback, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v != null ? Math.min(hi, Math.max(lo, n)) : fallback; };

export function loopConfig(env = process.env) {
    return {
        enabled: env.CHECK_LOOP_ENABLED === 'true',
        model: env.CHECK_LOOP_MODEL || 'openai/gpt-5.6-luna',
        // US dollars per million tokens, as listed for the model above. A different model needs its own two prices.
        priceIn: number(env.CHECK_LOOP_PRICE_IN, 0.2, 0.01, 100),
        priceOut: number(env.CHECK_LOOP_PRICE_OUT, 1.2, 0.01, 500),
        maxUsd: number(env.CHECK_LOOP_MAX_USD, 0.03, 0, 0.5),
        maxMs: number(env.CHECK_LOOP_MAX_MS, 120_000, 0, 300_000),
        dailyUsd: number(env.CHECK_LOOP_DAILY_USD, 1, 0, 50),
        maxChecks: number(env.CHECK_LOOP_MAX_CHECKS, 6, 1, 10),
    };
}

/** Money spent by the loop today, in memory. */
export function createDayLedger({ now = () => Date.now() } = {}) {
    let day = '';
    let usd = 0;
    const roll = () => { const d = new Date(now()).toISOString().slice(0, 10); if (d !== day) { day = d; usd = 0; } };
    return { spent() { roll(); return usd; }, add(v) { roll(); usd += v; } };
}

// ---------------------------------------------------------------------------
// The checklist

const asText = (files) => Object.entries(files).map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n');

export function checklistMessages({ prompt, files, maxChecks = 6 }) {
    return [
        { role: 'system', content: 'You write short browser checks for a small web app. You never change the app. Reply with ONLY one JSON object and no other text.' },
        { role: 'user', content: `The person asked for: "${String(prompt).trim()}"

THE APP'S FILES:
${asText(files)}

Write at most ${maxChecks} checks that tell whether the app does what was asked. Take WHAT to check from the request; use the code only to find the right selectors and the exact words on screen. A program runs each check on a freshly loaded page with empty storage, so every step must be exact.

Format: {"checks":[{"requirement":"<what was asked, a few words>","steps":[ ... ]}]}
Steps, run in order:
 {"do":"click","target":"<css selector>"} or {"do":"click","text":"<words on the control>"}
 {"do":"type","target":"<css>","value":"..."}   {"do":"select","target":"<css>","value":"<option value or label>"}
 {"do":"press","key":"Enter"}   {"do":"wait","ms":1200}   {"do":"reload"}
 {"expect":"text","target":"<css; leave out for the whole page>","contains":"..."}   {"expect":"notText","target":"<css>","contains":"..."}
 {"expect":"changes","target":"<css>"}  (its content is no longer what it was just after the page loaded)
 {"expect":"visible","target":"<css>"}   {"expect":"hidden","target":"<css>"}   {"expect":"count","target":"<css>","min":2}

Rules: "type" replaces whatever the field held. At most 15 steps a check. An expectation has "expect" as its key, never {"do":"expect"}. Every check has at least one expect. Test behaviour (press, type, then look), including settings the person can change and what must still be there after a reload. When something is on a screen or panel that is closed at the start, open it first. Never expect exact clock readings, random values, today's date or words you cannot derive from the code. Do not check looks, colours or sound. If the request asks for something the code does not seem to have, still write the check that would show it, so that it fails.` },
    ];
}

// words copied out of the source are on screen without the HTML spelling
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const asShown = (v) => v.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ENTITIES[e]);

const str = (v, max) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

/** Models do not keep to the shape asked for: an expectation is often written as a step that does "expect". */
function expectation(s) {
    if (s.do !== 'expect' && s.expect === undefined) return s;
    const out = { ...s, do: undefined, expect: s.expect ?? s.kind ?? s.type };
    if (out.expect === undefined) {
        if (out.notText !== undefined) out.expect = 'notText';
        else if (out.contains !== undefined || (out.target && typeof out.text === 'string')) out.expect = 'text';
        else if (out.min !== undefined) out.expect = 'count';
        else if (out.visible === false || out.hidden === true) out.expect = 'hidden';
        else if (out.target) out.expect = 'visible';
    }
    // the words looked for are sometimes put under the kind's own name, or under "text"
    if ((out.expect === 'text' || out.expect === 'notText') && out.contains === undefined) out.contains = out.notText ?? out.text;
    return out;
}

function cleanStep(step) {
    if (!step || typeof step !== 'object') return null;
    const s = expectation(step);
    const target = str(s.target, 200);
    const text = str(s.text, 80);
    if (s.do === 'click') return target ? { do: 'click', target } : text ? { do: 'click', text } : null;
    if (s.do === 'type' || s.do === 'select') return target && typeof s.value !== 'object' && s.value !== undefined ? { do: s.do, target, value: String(s.value).slice(0, 200) } : null;
    if (s.do === 'press') { const key = str(s.key, 12); return key && (KEYS.has(key) || key.length === 1) ? { do: 'press', key } : null; }
    if (s.do === 'wait') return { do: 'wait', ms: number(s.ms, 500, 0, 3000) };
    if (s.do === 'reload') return { do: 'reload' };
    if (s.expect === 'text' || s.expect === 'notText') { const contains = str(asShown(String(s.contains ?? '')), 200); return contains ? { expect: s.expect, ...(target && { target }), contains } : null; }
    if (s.expect === 'visible' || s.expect === 'hidden') return target ? { expect: s.expect, target } : text ? { expect: s.expect, text } : null;
    if (s.expect === 'changes') return target ? { expect: 'changes', target } : null;
    if (s.expect === 'count') return target ? { expect: 'count', target, min: number(s.min, 1, 0, 1000) } : null;
    return null;
}

/** The checks in a reply that can be run. A check with a step that cannot be read is left out whole. */
export function parseChecklist(reply, maxChecks = 6) {
    const s = String(reply || '');
    const from = s.indexOf('{');
    const to = s.lastIndexOf('}');
    if (from === -1 || to <= from) return [];
    let raw;
    try { raw = JSON.parse(s.slice(from, to + 1)); } catch { return []; }
    const out = [];
    for (const c of Array.isArray(raw?.checks) ? raw.checks : []) {
        const requirement = str(String(c?.requirement ?? '').trim().slice(0, 160), 160);
        const list = Array.isArray(c?.steps) ? c.steps : [];
        const steps = list.map(cleanStep);
        if (!requirement || !list.length || list.length > MAX_STEPS || steps.includes(null) || !steps.some((x) => x.expect)) continue;
        out.push({ requirement, steps });
        if (out.length === maxChecks) break;
    }
    return out;
}

// ---------------------------------------------------------------------------
// Running it

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (v) => String(v).replace(/\s+/g, ' ').trim().slice(0, 160);

/** In the page: what a person would read in an element (a field's value included). null: no such element. undefined: bad selector. */
function readTarget(selector) {
    let el;
    try { el = selector ? document.querySelector(selector) : document.body; } catch { return undefined; }
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const visible = box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    let text;
    if (el.tagName === 'SELECT') text = el.selectedOptions[0]?.textContent || '';
    else if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) text = el.checked ? 'checked' : 'unchecked';
    else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') text = el.value;
    else {
        const fields = [...el.querySelectorAll('input:not([type=password]):not([type=hidden]),textarea')].map((f) => f.value);
        text = `${el.innerText || ''} ${fields.join(' ')}`;
    }
    return { visible, text: text.replace(/\s+/g, ' ').trim(), html: el.innerHTML.slice(0, 20000) };
}

/**
 * In the page: the control a person would press for these words, clicked. What is in front wins over what a dialog or panel
 * covers, the words on a control over its hidden label, and an exact match over a partial one.
 */
function pressByText(words) {
    const norm = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const want = norm(words);
    const rank = (e) => {
        const shown = norm(e.innerText || e.value);
        const label = norm(e.getAttribute('aria-label'));
        const match = shown === want ? 0 : label === want ? 1 : shown.includes(want) ? 2 : !shown && label.includes(want) ? 3 : null;
        if (match === null) return null;
        const style = getComputedStyle(e);
        if (style.visibility === 'hidden') return null;
        e.scrollIntoView({ block: 'center', inline: 'center' });
        const r = e.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return (hit && (e === hit || e.contains(hit)) ? 0 : 10) + match;
    };
    let best = null;
    for (const e of document.querySelectorAll('button,a,label,summary,[role=button],[role=tab],[onclick],input[type=button],input[type=submit]')) {
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const score = rank(e);
        if (score !== null && (!best || score < best.score)) best = { e, score };
    }
    if (!best) return false;
    best.e.scrollIntoView({ block: 'center', inline: 'center' });
    best.e.click();
    return true;
}

function act(step) {
    let all;
    try { all = [...document.querySelectorAll(step.target)]; } catch { return 'bad selector'; }
    if (!all.length) return 'missing';
    const shown = (e) => { const r = e.getBoundingClientRect(); return (r.width || r.height) && getComputedStyle(e).visibility !== 'hidden'; };
    // a switch drawn by its label is often an input with no size of its own
    const el = all.find(shown) || all.find((e) => e.tagName === 'INPUT' && /checkbox|radio/.test(e.type));
    if (!el) return 'not visible';
    if (step.do === 'click') { el.click(); return 'ok'; }
    el.focus?.();
    if (step.do === 'select') {
        const option = [...(el.options || [])].find((o) => o.value === step.value || o.textContent.trim().toLowerCase() === step.value.toLowerCase());
        if (!option) return 'no such option';
        el.value = option.value;
    } else if (el.isContentEditable) el.textContent = step.value;
    else el.value = step.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
}

async function until(fn, ms) {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v.ok || Date.now() >= end) return v;
        await pause(100);
    }
}

async function runOne(browser, files, check) {
    const context = await browser.createBrowserContext();
    try {
        const page = await context.newPage();
        await page.setViewport({ width: 390, height: 844 });
        await serveFromMemory(page, files);
        const thrown = [];
        page.on('pageerror', (e) => thrown.push(short(e.message)));
        page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Test' : undefined).catch(() => {}));
        await page.goto(`${CHECK_ORIGIN}/index.html`, { waitUntil: 'load', timeout: 6000 });
        await pause(250);
        const read = (target) => page.evaluate(readTarget, target || null);
        const before = new Map();
        for (const s of check.steps) if (s.expect === 'changes') before.set(s.target, await read(s.target));
        const failed = (detail) => ({ status: 'fail', detail: short(detail) });
        const unclear = (detail) => ({ status: 'unclear', detail: short(detail) });
        for (const [i, s] of check.steps.entries()) {
            const at = `step ${i + 1}`;
            if (s.do) {
                if (s.do === 'wait') await pause(s.ms);
                else if (s.do === 'reload') { await page.reload({ waitUntil: 'load', timeout: 6000 }); await pause(250); }
                else if (s.do === 'press') await page.keyboard.press(s.key === 'Space' ? ' ' : s.key);
                else {
                    const done = await until(async () => {
                        const r = s.text ? ((await page.evaluate(pressByText, s.text)) ? 'ok' : 'missing') : await page.evaluate(act, s);
                        return { ok: r === 'ok', r };
                    }, FIND_MS);
                    // a control the check could not use says more about the check than about the app
                    if (!done.ok) return unclear(`${at}: could not ${s.do} ${s.target || `"${s.text}"`} (${done.r})`);
                }
                await pause(120);
                if (thrown.length) return failed(`${at}: the app threw: ${thrown[0]}`);
                const broken = await brokenOnScreen(page);
                if (broken) return failed(`${at}: the screen shows "${broken}"`);
                continue;
            }
            const seen = await until(async () => {
                if (s.expect === 'count') {
                    const n = await page.evaluate((sel) => { try { return document.querySelectorAll(sel).length; } catch { return -1; } }, s.target);
                    return n < 0 ? { ok: false, bad: true } : { ok: n >= s.min, saw: `${n}` };
                }
                if (s.text) {
                    const found = await page.evaluate((words) => (document.body.innerText || '').toLowerCase().includes(words.toLowerCase()), s.text);
                    return { ok: s.expect === 'visible' ? found : !found, saw: found ? 'on screen' : 'not on screen' };
                }
                const v = await read(s.target);
                if (v === undefined) return { ok: false, bad: true };
                if (s.expect === 'visible') return { ok: !!v?.visible, saw: v ? 'hidden' : 'no such element' };
                if (s.expect === 'hidden') return { ok: !v?.visible, saw: 'visible' };
                if (v === null) return { ok: false, saw: 'no such element' };
                if (s.expect === 'changes') { const was = before.get(s.target); return { ok: !was || was.text !== v.text || was.html !== v.html, saw: `still "${v.text.slice(0, 60)}"` }; }
                const has = v.text.toLowerCase().includes(s.contains.replace(/\s+/g, ' ').toLowerCase());
                return { ok: s.expect === 'text' ? has : !has, saw: `"${v.text.slice(0, 90)}"` };
            }, FIND_MS);
            if (seen.bad) return unclear(`${at}: the selector ${s.target} cannot be read`);
            if (!seen.ok) return failed(`${at}: expected ${s.expect} ${s.target || s.text || 'on the page'}${s.contains ? ` "${s.contains}"` : s.min !== undefined ? ` at least ${s.min}` : ''}, saw ${seen.saw}`);
            if (thrown.length) return failed(`${at}: the app threw: ${thrown[0]}`);
        }
        return { status: 'pass' };
    } catch (e) {
        return { status: 'unclear', detail: short(`the check could not be run: ${e.message}`) };
    } finally {
        await context.close().catch(() => {});
    }
}

/** results (one per check, in order), or null when there is no usable browser. Stops at the deadline; the rest are unclear. */
export async function runChecklist(files, checks, { chrome = process.env.CHROME_PATH, deadline = Infinity, now = () => Date.now() } = {}) {
    if (!chrome) return null;
    let browser;
    try {
        const puppeteer = (await import('puppeteer-core')).default;
        browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: LAUNCH_ARGS });
    } catch { return null; }
    const results = [];
    try {
        for (const c of checks) {
            const left = Math.min(CHECK_TIMEOUT_MS, deadline - now());
            if (left < 1000) { results.push({ status: 'unclear', detail: 'out of time' }); continue; }
            let timer;
            results.push(await Promise.race([runOne(browser, files, c), new Promise((r) => { timer = setTimeout(() => r({ status: 'unclear', detail: 'the check took too long' }), left); })]));
            clearTimeout(timer);
        }
    } finally {
        const proc = browser.process();
        await Promise.race([browser.close().catch(() => {}), pause(3000)]);
        proc?.kill('SIGKILL');
    }
    return results;
}

// ---------------------------------------------------------------------------
// The repair

export function repairMessages({ rules, prompt, files, failures }) {
    const list = failures.map((f, i) => `${i + 1}. Asked: ${f.requirement}\n   Steps run: ${JSON.stringify(f.steps)}\n   Result: ${f.detail}`).join('\n');
    return [
        { role: 'system', content: `${rules}${EDIT_FORMAT}` },
        { role: 'user', content: `A person asked for this web app: "${String(prompt).trim()}"

CURRENT FILES:
${asText(files)}

A program ran these checks in a browser, each on a freshly loaded page with empty storage, and they failed:
${list}

For each one, read the code and decide whether the app really falls short of what was asked. Fix only real defects, with the smallest edits that do it. A check can be wrong (a bad selector, a wrong guess about order, wording, rounding or timing): do not bend the app to suit a wrong check. If nothing in the app is really wrong, reply with exactly: NO_CHANGE` },
    ];
}

// ---------------------------------------------------------------------------
// The loop

const bytes = (messages) => messages.reduce((n, m) => n + Buffer.byteLength(typeof m.content === 'string' ? m.content : JSON.stringify(m.content)), 0);
const count = (results, status) => results.filter((r) => r.status === status).length;

/** The repaired app may replace the build only if nothing that passed stops passing and fewer checks fail. */
export function isBetter(before, after) {
    if (before.some((r, i) => (r.status === 'pass' && after[i]?.status !== 'pass') || (r.status === 'unclear' && after[i]?.status === 'fail'))) return false;
    return count(after, 'fail') < count(before, 'fail') && count(after, 'pass') > count(before, 'pass');
}

/**
 * files: the build's own files (what the model wrote). check / scan: the normal gates, as for any draft. forRun(files): the
 * files as they ship, for the browser. Returns { files, report }; files is the input object unless the repair was adopted.
 * report: { stop, checks, passed, failed, unclear, repair, costUsd, calls, ms } plus `detail` (texts; not for logs).
 */
export async function checkAndRepair({ prompt, files, llm, rules, check, scan = null, forRun = (f) => f, config = loopConfig(), ledger = createDayLedger(), deadline = Infinity, now = () => Date.now(), run = runChecklist }) {
    const start = now();
    const end = Math.min(deadline, start + config.maxMs);
    const report = { stop: 'done', checks: 0, passed: 0, failed: 0, unclear: 0, repair: 'none', costUsd: 0, calls: 0, ms: 0, detail: [] };
    const finish = (stop, out = files) => { report.stop = stop; report.ms = now() - start; return { files: out, report }; };

    async function call(messages, wanted, needed) {
        const inputTokens = Math.ceil(bytes(messages) / 2.5) + 100; // generous: code runs to more bytes a token than this
        const inputUsd = (inputTokens * config.priceIn) / 1e6;
        const left = Math.min(config.maxUsd - report.costUsd, config.dailyUsd - ledger.spent());
        const affordable = Math.floor(((left - inputUsd) / config.priceOut) * 1e6);
        if (affordable < needed) return { stop: config.dailyUsd - ledger.spent() < config.maxUsd - report.costUsd ? 'daily_cap' : 'cost_cap' };
        if (end - now() < 8000) return { stop: 'time_cap' };
        const maxTokens = Math.min(wanted, affordable);
        const worst = inputUsd + (maxTokens * config.priceOut) / 1e6;
        const charge = (usd) => { report.costUsd += usd; ledger.add(usd); };
        report.calls += 1;
        try {
            const res = await llm.chat({
                model: config.model, messages, maxTokens, deadline: end, maxAttempts: 1, breaker: false,
                extra: { reasoning: { effort: 'low' }, provider: { max_price: { prompt: config.priceIn, completion: config.priceOut } } },
            });
            charge(res.costUsd || worst);
            return { text: res.text, finish: res.finish };
        } catch (e) {
            const refused = e?.status >= 400 && e.status < 500; // turned away before anything ran
            charge(typeof e?.costUsd === 'number' && e.costUsd > 0 ? e.costUsd : refused || e?.name === 'BudgetExceededError' ? 0 : worst);
            return { stop: e?.deadline || /timeout/i.test(e?.message || '') ? 'time_cap' : 'provider_error' };
        }
    }

    try {
        if (Object.values(files).reduce((n, c) => n + Buffer.byteLength(String(c)), 0) > MAX_APP_BYTES) return finish('too_large');
        if (llm.dailyBudgetUsd !== undefined && llm.spentToday > llm.dailyBudgetUsd * 0.7) return finish('daily_budget');
        const asked = await call(checklistMessages({ prompt, files, maxChecks: config.maxChecks }), 4000, 1200);
        if (asked.stop) return finish(asked.stop);
        const checks = parseChecklist(asked.text, config.maxChecks);
        if (!checks.length) return finish('no_checklist');
        report.checks = checks.length;
        const results = await run(forRun(files), checks, { deadline: end, now });
        if (!results) return finish('no_browser');
        // a failure counts only if it happens again
        const again = results.map((r, i) => (r.status === 'fail' ? i : -1)).filter((i) => i >= 0);
        if (again.length) {
            const second = await run(forRun(files), again.map((i) => checks[i]), { deadline: end, now });
            again.forEach((i, k) => { if (second && second[k].status !== 'fail') results[i] = { status: 'unclear', detail: 'did not fail twice' }; });
        }
        Object.assign(report, { passed: count(results, 'pass'), failed: count(results, 'fail'), unclear: count(results, 'unclear') });
        report.detail = checks.map((c, i) => ({ requirement: c.requirement, steps: c.steps, ...results[i] }));
        if (!report.failed) return finish('done');

        const failures = report.detail.filter((d) => d.status === 'fail');
        const fixed = await call(repairMessages({ rules, prompt, files, failures }), REPAIR_TOKENS, REPAIR_TOKENS_LEAST);
        if (fixed.stop) { report.repair = 'skipped'; return finish(fixed.stop); }
        const edits = parseEdits(fixed.text);
        if (edits && !edits.length) { report.repair = 'no_change'; return finish('done'); }
        const applied = edits ? applyEdits(files, edits) : { ok: false, problem: 'unreadable edit block' };
        if (!applied.ok) { report.repair = 'rejected_edits'; report.problem = applied.problem; return finish('done'); }
        const merged = applied.files;
        if (Object.entries(merged).every(([p, c]) => c === files[p])) { report.repair = 'no_change'; return finish('done'); }
        const gate = await check(merged);
        if (!gate.ok || (scan && !(await scan(merged)).ok)) { report.repair = 'rejected_checks'; return finish('done'); }
        const after = await run(forRun(merged), checks, { deadline: end, now });
        if (!after) { report.repair = 'rejected_unproven'; return finish('no_browser'); }
        report.after = { passed: count(after, 'pass'), failed: count(after, 'fail'), unclear: count(after, 'unclear') };
        report.detail = report.detail.map((d, i) => ({ ...d, after: after[i] }));
        if (!isBetter(results, after)) { report.repair = 'rejected_not_better'; return finish('done'); }
        report.repair = 'adopted';
        return finish('done', merged);
    } catch (e) {
        console.warn(`[checkloop] left the build as it was: ${short(e.message)}`);
        return finish('error');
    }
}

/** What goes on the outcome line: counts and codes only. */
export const loopOutcome = ({ stop, checks, passed, failed, unclear, repair, costUsd, calls, ms, after }) => ({ stop, checks, passed, failed, unclear, repair, calls, ms, costUsd: Number(costUsd.toFixed(6)), ...(after && { afterFailed: after.failed }) });
