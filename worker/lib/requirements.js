// Requirement checklist: read the explicit asks out of the prompt (and a reviewed plan) with keywords, no model call, and for the asks that
// can be tested cheaply, run an executed check in the headless browser (a button exists and can be clicked, a form submits, something is
// written to localStorage or the app database). The result is a pass / fail / unverified list stored with the project.
//
// This never decides whether an app is delivered: it runs after the build has passed its normal checks and only produces data.
// Anything it cannot test is listed as "unverified" with the reason, never as a pass. Keywords are English; a prompt in another language
// yields few or no testable items (listed as unverified) rather than wrong ones.
import { LAUNCH_ARGS, serveFromMemory, CHECK_ORIGIN, filesForRun } from './browsercheck.js';

const MAX_REQUIREMENTS = 12;
const MAX_TEXT = 100;

const FEATURE_VERB = /\b(with|includes?|including|add|adds|allows?|lets?|should|must|can|supports?|tracks?|shows?|displays?|needs?|wants?|has|have|enter|submit|saves?|stores?|remember)\b/i;
// kind -> test. Several kinds can match one clause; each becomes its own item.
const KINDS = [
    ['button', /\bbuttons?\b|\bclick(?:s|ing)?\b|\btap(?:s|ping)?\b|\bpress(?:es|ing)?\b/i],
    ['form', /\bforms?\b|\bsubmit\b|\bsign[- ]?up\b|\bregistration\b|\binput (?:fields?|box(?:es)?)\b|\btext (?:fields?|box(?:es)?)\b|\bcontact (?:us|page)\b/i],
    ['storage', /\bsav(?:e|es|ed|ing)\b|\bpersist\w*|\bremember\w*|\blocal ?storage\b|\bstor(?:e|es|ed)\b/i],
    ['db', /\bdatabase\b|\bshared data\b|\bshared (?:between|across|with)\b|\bsync(?:s|ed)? (?:across|between)\b/i],
];
// A clause that says the opposite ("no database", "without sign up", "nothing is saved", "does not need a form") is not an ask, and is not checked.
const NEGATION = /\b(?:no|not|without|never|nothing|none|don'?t|doesn'?t|isn'?t|aren'?t|won'?t|can'?t|cannot|shouldn'?t|mustn'?t)\b|n['’]t\b/i;
const LABEL_QUOTED = /["“‘']([^"”’']{1,30})["”’']\s*button|button\s+(?:labell?ed|called|named|saying|that says)\s+["“‘']?([A-Za-z0-9 ]{1,30})["”’']?/i;

const clip = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);

/** Deterministic. Returns [{ id, kind, text, source, testable, label? }]; kind is button | form | storage | db | other. */
export function extractRequirements({ prompt = '', plan = null } = {}) {
    const out = [];
    const seen = new Set();
    const add = (text, source) => {
        const t = clip(text);
        if (t.length < 3 || NEGATION.test(t)) return;
        let kinds = KINDS.filter(([, re]) => re.test(t)).map(([k]) => k);
        if (kinds.includes('db')) kinds = kinds.filter((k) => k !== 'storage'); // "store it in a database" asks for the database, not for saving on the device
        if (!kinds.length && !FEATURE_VERB.test(t)) return;
        for (const kind of kinds.length ? kinds : ['other']) {
            const label = kind === 'button' ? (LABEL_QUOTED.exec(t)?.slice(1).find(Boolean) || '').trim() : '';
            const key = `${kind}|${label.toLowerCase()}|${t.toLowerCase()}`;
            if (seen.has(key) || out.length >= MAX_REQUIREMENTS) continue;
            seen.add(key);
            out.push({ id: `r${out.length + 1}`, kind, text: t, source, testable: kind !== 'other', ...(label ? { label } : {}) });
        }
    };
    for (const clause of String(prompt).split(/[.;!?\n]+|,\s*(?:and\s+)?|\s+but\s+/)) add(clause, 'prompt');
    for (const f of plan?.features || []) add(f, 'plan');
    return out;
}

// ---- in-page code. These run inside the checked page (serialised with toString): self-contained, no outside references.
function helpers() {
    const CONTROLS = 'button,[role=button],input[type=submit],input[type=button],a[href^="#"],[onclick]';
    const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.disabled; };
    return {
        CONTROLS,
        visible,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        controls: () => [...document.querySelectorAll(CONTROLS)].filter(visible),
        fill() {
            document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]),textarea').forEach((i) => {
                const t = i.type;
                i.value = t === 'number' ? '5' : t === 'email' ? 'a@b.co' : t === 'date' ? '2026-01-15' : t === 'password' ? 'Passw0rd!' : 'Test';
                i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true }));
            });
            document.querySelectorAll('select').forEach((s) => { if (s.options.length > 1) s.selectedIndex = 1; s.dispatchEvent(new Event('change', { bubbles: true })); });
        },
        snapshot: () => `${document.body ? document.body.innerHTML.length : 0}|${window.__vbReq ? window.__vbReq.ls : 0}`,
    };
}

async function probeButton(H, label) {
    const all = H.controls();
    const text = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || e.title || '').toLowerCase();
    const pool = label ? all.filter((e) => text(e).includes(label.toLowerCase())) : all;
    if (!pool.length) return { status: 'fail', detail: label ? `no visible button labelled "${label}"` : 'no visible, enabled button was found' };
    let err = null;
    const onerr = (e) => { err = String((e && e.message) || e).slice(0, 80); };
    window.addEventListener('error', onerr);
    pool[0].click();
    await H.sleep(150);
    window.removeEventListener('error', onerr);
    return err ? { status: 'fail', detail: 'clicking the button raised an error' } : { status: 'pass', detail: label ? `found "${label}" and clicked it` : 'found a button and clicked it' };
}

async function probeForm(H) {
    H.fill();
    let submits = 0;
    document.addEventListener('submit', () => { submits += 1; }, true);
    const forms = [...document.querySelectorAll('form')].filter((f) => f.getClientRects().length);
    if (forms.length) {
        for (const f of forms.slice(0, 3)) {
            try { f.requestSubmit(); } catch (e) { const b = f.querySelector('[type=submit],button'); if (b) b.click(); }
            await H.sleep(100);
        }
        return submits ? { status: 'pass', detail: 'the form submitted' } : { status: 'fail', detail: 'the form never submitted (it may reject ordinary test values)' };
    }
    const inputs = [...document.querySelectorAll('input:not([type=hidden]),textarea,select')].filter(H.visible);
    if (!inputs.length) return { status: 'fail', detail: 'no form or input fields were found' };
    const before = H.snapshot();
    for (const b of H.controls().slice(0, 8)) { b.click(); await H.sleep(80); }
    return H.snapshot() !== before ? { status: 'pass', detail: 'after filling the inputs, a button changed the page' } : { status: 'fail', detail: 'filling the inputs and clicking the buttons changed nothing' };
}

async function probeStorage(H) {
    H.fill();
    if (window.__vbReq) window.__vbReq.ls = 0; // writes made while the page loaded are not evidence that using the app saves anything
    for (const b of H.controls().slice(0, 12)) { b.click(); await H.sleep(80); }
    return window.__vbReq && window.__vbReq.ls > 0 ? { status: 'pass', detail: 'using the controls wrote to localStorage' } : { status: 'fail', detail: 'nothing was saved on this device while using the controls' };
}

async function probeDb(H) {
    const db = window.vibe && window.vibe.db;
    if (!db || typeof db.from !== 'function') return { status: 'fail', detail: 'the app does not use the app database (data stays on this device or is not kept)' };
    // Writes are counted inside the check's stand-in database (lib/vibeFake.js), so a table handle taken when the page loaded counts too.
    window.__vbReq.db = 0; // writes made while the page loaded are not evidence that using the app saves anything
    H.fill();
    for (const b of H.controls().slice(0, 12)) { b.click(); await H.sleep(80); }
    await H.sleep(200);
    return window.__vbReq.db > 0 ? { status: 'pass', detail: 'using the controls wrote to the app database' } : { status: 'fail', detail: 'no database write was seen while using the controls' };
}

const PROBES = { button: probeButton, form: probeForm, storage: probeStorage, db: probeDb };

const unverified = (r, reason) => ({ id: r.id, kind: r.kind, text: r.text, source: r.source, status: 'unverified', detail: reason });

/**
 * Runs the testable items against the finished app. Always resolves (never throws): a failure of the harness leaves items "unverified".
 * Returns [{ id, kind, text, source, status: 'pass' | 'fail' | 'unverified', detail }].
 * opts: chrome, vibe (platform database enabled for this build), verify, packs, timeoutMs (whole budget), puppeteer (injected in tests).
 */
export async function runRequirementChecks(files, requirements, { chrome = process.env.CHROME_PATH, vibe = false, verify = false, packs = false, timeoutMs = 20000, graceMs = 5000, puppeteer = null } = {}) {
    const results = new Map();
    for (const r of requirements) if (!r.testable) results.set(r.id, unverified(r, 'no automatic check exists for this kind of requirement yet'));
    const todo = requirements.filter((r) => r.testable);
    const finish = (reason) => requirements.map((r) => results.get(r.id) || unverified(r, reason));
    if (!todo.length) return finish('');
    if (!chrome) return finish('the browser check is not available on this builder');
    let pp = puppeteer;
    if (!pp) { try { pp = (await import('puppeteer-core')).default; } catch { return finish('the browser check is not available on this builder'); } }
    const deadline = Date.now() + timeoutMs;
    const state = { browser: null, over: false };
    const work = (async () => {
        try {
            const runFiles = filesForRun(files, { vibe, packs, verify });
            state.browser = await pp.launch({ executablePath: chrome, headless: true, args: LAUNCH_ARGS, timeout: 10000 });
            if (state.over) return;
            const cache = new Map(); // two asks of the same kind and label share one executed check
            for (const r of todo) {
                if (state.over) return;
                if (Date.now() > deadline) { results.set(r.id, unverified(r, 'the time budget for checks ran out')); continue; }
                if (r.kind === 'db' && !vibe) { results.set(r.id, unverified(r, 'the app database is not enabled for this build')); continue; }
                const key = `${r.kind}|${r.label || ''}`;
                if (!cache.has(key)) cache.set(key, await runOne(state.browser, runFiles, r, Math.max(1000, deadline - Date.now())));
                const v = cache.get(key);
                if (!state.over) results.set(r.id, { id: r.id, kind: r.kind, text: r.text, source: r.source, status: v.status, detail: v.detail });
            }
        } catch {
            // harness trouble: whatever is not decided stays unverified
        }
    })();
    // The whole pass has a hard limit (the budget plus a short grace): the build slot is not held by a page that never answers or a browser that
    // never starts or closes. At the limit the browser process is killed and whatever is not decided stays unverified.
    let timer;
    const hardLimit = new Promise((resolve) => { timer = setTimeout(() => resolve('limit'), Math.max(0, timeoutMs) + graceMs); timer.unref?.(); });
    const outcome = await Promise.race([work.then(() => 'done'), hardLimit]);
    clearTimeout(timer);
    state.over = true;
    await closeBrowser(state.browser, { force: outcome === 'limit' });
    return finish(outcome === 'limit' ? 'the check timed out' : 'the check could not be completed');
}

/** Closes the browser and makes sure its process is gone. At the hard limit (force) the process is killed first and nothing waits for it; otherwise a close that does not return in a few seconds is followed by a kill. Never throws. */
async function closeBrowser(browser, { force = false } = {}) {
    if (!browser) return;
    const kill = () => { try { browser.process?.()?.kill('SIGKILL'); } catch { /* already gone */ } };
    if (force) {
        kill();
        try { Promise.resolve(browser.close()).catch(() => {}); } catch { /* ignore */ }
        return;
    }
    let timer;
    try { await Promise.race([browser.close(), new Promise((r) => { timer = setTimeout(r, 3000); timer.unref?.(); })]); } catch { /* ignore */ }
    clearTimeout(timer);
    kill();
}

async function runOne(browser, runFiles, r, budgetMs) {
    let page;
    try {
        page = await browser.newPage();
        await serveFromMemory(page, runFiles);
        page.on('dialog', (d) => d.dismiss().catch(() => {}));
        await page.evaluateOnNewDocument(() => {
            window.__vbReq = { ls: 0, db: 0 };
            const set = Storage.prototype.setItem;
            Storage.prototype.setItem = function (...a) { try { if (this === window.localStorage) window.__vbReq.ls += 1; } catch (e) { /* storage blocked */ } return set.apply(this, a); };
        });
        const work = (async () => {
            await page.goto(`${CHECK_ORIGIN}/index.html`, { waitUntil: 'load', timeout: 12000 });
            await new Promise((x) => setTimeout(x, 300));
            const src = `(${PROBES[r.kind].toString()})(${helpers.toString()}(), ${JSON.stringify(r.label || '')})`;
            return page.evaluate(src);
        })();
        const res = await Promise.race([work, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), Math.min(8000, budgetMs)))]);
        return res && (res.status === 'pass' || res.status === 'fail') ? { status: res.status, detail: String(res.detail || '').slice(0, 160) } : { status: 'unverified', detail: 'the check gave no answer' };
    } catch (e) {
        return { status: 'unverified', detail: e?.message === 'timeout' ? 'the check timed out' : 'the check could not run' };
    } finally {
        try { await page?.close(); } catch { /* ignore */ }
    }
}
