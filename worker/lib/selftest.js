// The self-test: after a new app is built, it is opened at phone size in a headless browser and used the way a person would,
// then the person is told plainly what was tried and passed, what did not work (and whether the one repair fixed it), and what
// could not be tried at all (real emails, real payments, WhatsApp delivery, AI replies, ...). Nothing is called "checked" unless
// it ran here.
//
//   opens    the app loads on a phone-sized screen without an error and shows something
//   fits     nothing is wider than the phone's screen (no sideways scrolling)
//   main     the one thing the app is for: an entry is kept after a reload (persist), a second visitor sees what the first added
//            (shared), an order opens a WhatsApp link to the shop's number with the order filled in (whatsapp), or pressing the
//            app's controls makes the screen respond without an error (anything else)
//   second   one more action: mark the entry done or delete it and reload (persist), the second visitor adds and the first sees it
//            (shared), the cart changes when an item is added (whatsapp), a second control responds (anything else)
//
// Every item has a status: passed, failed, repaired (failed, then the one repair fixed it), not_repaired (failed, and the repair
// did not fix it or was not kept) or not_tested (it could not be tried, with the reason in `code`). The words are written from
// these codes elsewhere (the API, in the person's language); this module only says what happened.
//
// The app is untrusted code and runs exactly as in the main-flow check (lib/flowcheck.js): served from memory on a made-up origin,
// every other request blocked, tables in an in-memory store with the platform's access rules. No model call, except the one
// repair (search-and-replace edits through the build's own model client, at most one call per build).
// Off unless SELF_TEST_ENABLED is exactly "true".
import {
    flowKind, createFlowStore, openPage, fill, press, shownText, readWhatsAppUrl,
    TOKEN, ADD, ORDER, CONTROLS, SKIP, WA_URL, FLOW_SCRIPT, LAUNCH_ARGS,
} from './flowcheck.js';
import { noticeLanguage } from './devicenotice.js';
import { EDIT_FORMAT, parseEdits, applyEdits } from './edits.js';

export const selfTestOn = (env = process.env) => env.SELF_TEST_ENABLED === 'true';

export const STATUSES = Object.freeze(['passed', 'failed', 'repaired', 'not_repaired', 'not_tested']);
export const ITEMS = Object.freeze(['opens', 'fits', 'main', 'second']);
export const UNTESTED = Object.freeze(['email_codes', 'google_signin', 'payments', 'whatsapp_delivery', 'notifications', 'ai_replies', 'outside_data', 'device_features', 'later_jobs', 'real_phones', 'maker_inbox', 'file_uploads', 'email_or_sms']);

const TOKEN_B = 'Flowcheck Ben';
const DONE = /\b(done|complete[d]?|finish(ed)?|mark|check(ed)?|toggle|tick)\b|✓|✔|☐|☑|✅|hecho|completad|terminad|fait|terminé|erledigt|fertig|feito|concluí|fatto|completato|готово|выполн|сделано|完成|済|완료|tamam|selesai/i;
const DELETE = /delet|remov|trash|discard|🗑|^\s*[×✕✖x]\s*$|borrar|eliminar|quitar|löschen|entfernen|supprimer|excluir|apagar|elimina|rimuovi|удал|削除|删除|삭제|sil\b|hapus/i;
// the main button of an entry form: ADD, plus the words of forms that ask or look something up
const MAIN = new RegExp(`${ADD.source}|\\b(ask|go|search|find|explain|generate|calculate|convert|book|reserve|request|start)\\b|preguntar|buscar|reservar|enviar|demander|chercher|fragen|suchen|buchen|perguntar|спрос|найти|забронир|отправ`, 'i');
const WHATSAPP_BUTTON = /whats ?app|wa\.me|واتس|व्हाट्सएप|ватсап|왓츠앱/i;
const ORDER_NOT_ADD = new RegExp(`^(?!.*\\b(add|añadir|agregar|adicionar|ajouter|hinzufügen|aggiungi)\\b).*(${ORDER.source})`, 'i');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// errors that come from the test browser having no network (the AI, outside data, the platform): not the app's fault here
const ENVIRONMENT_ERROR = /\bvibe[:.]|network|failed to fetch|load failed|ERR_|blockedbyclient|net::/i;

/** The app's own code, without the platform's SDK (it is added for the run). */
export function ownCode(files) {
    return Object.entries(files || {})
        .filter(([p, c]) => /\.(html?|m?js)$/i.test(p) && p.split('/').pop() !== 'vibe.js' && typeof c === 'string')
        .map(([, c]) => c).join('\n');
}

/** What the app uses that a test browser cannot try for real. Codes, in a fixed order. */
export function untestedFor(files, { kind = null, spec = null } = {}) {
    const code = ownCode(files);
    const out = new Set();
    if (/vibe\s*\.\s*auth\s*\.\s*(signIn|requestCode|verifyCode)\s*\(/.test(code)) out.add('email_codes');
    if (/vibe\s*\.\s*auth\s*\.\s*signInWithGoogle\s*\(/.test(code)) out.add('google_signin');
    if (/vibe\s*\.\s*pay\b|stripe|paypal|checkout\.session|razorpay|mercadopago/i.test(code)) out.add('payments');
    if (/wa\.me\/|api\.whatsapp\.com|whatsapp:\/\//i.test(code)) out.add('whatsapp_delivery');
    if (/vibe\s*\.\s*notify\b|new\s+Notification\s*\(|Notification\.requestPermission|pushManager/.test(code)) out.add('notifications');
    if (/vibe\s*\.\s*ai\s*\.\s*(chat|ask)\s*\(/.test(code)) out.add('ai_replies');
    if (/vibe\s*\.\s*api\s*\(|\bfetch\s*\(\s*['"`]https?:|XMLHttpRequest|new\s+WebSocket\s*\(/.test(code)) out.add('outside_data');
    if (/vibe\s*\.\s*device\b|getUserMedia|geolocation|navigator\.vibrate|DeviceOrientation|bluetooth|navigator\.contacts/.test(code)) out.add('device_features');
    if (typeof files?.['vibe.jobs.json'] === 'string' || /vibe\s*\.\s*jobs\b/.test(code)) out.add('later_jobs');
    const shared = kind === 'shared' || Object.values(spec?.tables || {}).some((t) => ['guest', 'public_read', 'authenticated'].includes(t?.access));
    if (shared) out.add('real_phones');
    if (Object.values(spec?.tables || {}).some((t) => t?.access === 'inbox' || t?.access === 'submit')) out.add('maker_inbox');
    if (/vibe\s*\.\s*storage\b|type\s*=\s*["']?file\b/.test(code)) out.add('file_uploads');
    if (/mailto:|sms:|smsto:/i.test(code)) out.add('email_or_sms');
    return UNTESTED.filter((u) => out.has(u));
}

const item = (id, status, code, detail) => ({ id, status, code, ...(detail && { detail: String(detail).slice(0, 160) }) });

// what is on the screen, plus a short fingerprint of every canvas (a game draws there)
const snapshot = (page) => page.evaluate(() => {
    const text = document.body ? document.body.innerText : '';
    const canvases = [...document.querySelectorAll('canvas')].map((c) => { try { const u = c.toDataURL(); return `${u.length}:${u.slice(-48)}`; } catch (e) { return ''; } }).join('|');
    const state = [...document.querySelectorAll('input[type=checkbox],input[type=radio],[aria-pressed],[aria-checked]')].map((e) => `${e.checked || ''}${e.getAttribute('aria-pressed') || ''}${e.getAttribute('aria-checked') || ''}`).join('');
    return { text, canvases, state };
}).catch(() => ({ text: '', canvases: '', state: '' }));
const lines = (t) => new Set(String(t || '').split('\n').map((l) => l.trim()).filter((l) => l && l.length < 200));
const appErrors = (errs) => errs.filter((e) => !ENVIRONMENT_ERROR.test(e));

/** Phone layout: wider than the screen by more than a few pixels? */
// clientWidth is the layout width (390 with a device-width viewport); a phone browser zooms out to show a wider page, so innerWidth grows with it
const overflow = (page) => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0) - document.documentElement.clientWidth).catch(() => 0);

/** Presses visible controls one at a time and notes which ones change the screen. Returns [{label, changed, error}]. */
async function tryControls(page, errs, { max = 10, settleMs = 350 } = {}) {
    const out = [];
    const total = await page.evaluate((sel) => document.querySelectorAll(sel).length, CONTROLS).catch(() => 0);
    for (let i = 0; i < Math.min(total, 40) && out.length < max; i++) {
        const before = await snapshot(page);
        const errBefore = appErrors(errs).length;
        const label = await page.evaluate((sel, i, skip) => {
            const e = document.querySelectorAll(sel)[i];
            if (!e) return null;
            const r = e.getBoundingClientRect();
            if (!r.width || !r.height || e.disabled) return null;
            const st = getComputedStyle(e);
            if (st.visibility === 'hidden' || st.display === 'none') return null;
            const text = (e.getAttribute('aria-label') || e.innerText || e.value || e.title || e.id || '').trim().slice(0, 60);
            if (new RegExp(skip, 'i').test(text)) return null;
            e.click();
            return text || '(unlabelled)';
        }, CONTROLS, i, SKIP.source).catch(() => null);
        if (label === null) continue;
        await sleep(settleMs);
        const after = await snapshot(page);
        const newErrors = appErrors(errs).slice(errBefore);
        out.push({ label, changed: after.text !== before.text || after.canvases !== before.canvases || after.state !== before.state, error: newErrors[0] || null });
    }
    return out;
}

/** The deepest element showing `token`, walked up to the nearest ancestor that also holds a control. */
async function entryControls(page, token) {
    return page.evaluate((token, doneSrc, delSrc) => {
        const done = new RegExp(doneSrc, 'i'); const del = new RegExp(delSrc, 'i');
        const strong = /delet|trash|🗑|borrar|eliminar|löschen|supprimer|excluir|apagar|elimina|удал|削除|删除|삭제|hapus/i;
        const unit = /\b(one|unit|units|item|qty|quantity|una|uno|unidad|une|unité|eins|einheit|um|uma|unidade|1)\b|^\s*[+−-]\s*$/i;
        const label = (c) => (c.getAttribute('aria-label') || c.innerText || c.title || c.value || '').trim();
        const leaves = [...document.querySelectorAll('body *')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.includes(token)) || (e.children.length === 0 && (e.value || '').includes(token)));
        // for every place the entry shows, the nearest box around it with a done or delete control; the box with the fewest
        // controls is the entry's own row (a wider one is the whole list, where the first delete button may be another entry's)
        let best = null;
        for (const leaf of leaves) {
            // an entry is never inside a control: the same words on a choice button (a service card) are not the entry
            if (leaf.closest('input,textarea,select,option,button,[role=button],[role=radio],[role=option],label')) continue;
            let box = leaf;
            for (let up = 0; up < 6 && box && box !== document.body; up++) {
                // a box that holds a form is past the entry (a booking list under its form): its controls are the form's
                if (box.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=number]),select,textarea')) break;
                const controls = [...box.querySelectorAll('button,[role=button],input[type=checkbox],[role=checkbox],[onclick]')].filter((c) => { const r = c.getBoundingClientRect(); return r.width && r.height && !c.disabled; });
                const toggle = controls.find((c) => c.type === 'checkbox' || c.getAttribute('role') === 'checkbox' || done.test(label(c)));
                // "delete" before "remove": "Remove one unit" lowers a stock, "Delete" deletes the entry
                const deletes = controls.filter((c) => del.test(label(c)) || del.test(typeof c.className === 'string' ? c.className : ''));
                const remove = deletes.find((c) => strong.test(label(c)) && !unit.test(label(c))) || deletes.find((c) => !unit.test(label(c)));
                if (toggle || remove) { if (!best || controls.length < best.n) best = { box, toggle, remove, n: controls.length }; break; }
                box = box.parentElement;
            }
        }
        document.querySelectorAll('[data-vb-selftest-entry],[data-vb-selftest-toggle],[data-vb-selftest-remove]').forEach((e) => { e.removeAttribute('data-vb-selftest-entry'); e.removeAttribute('data-vb-selftest-toggle'); e.removeAttribute('data-vb-selftest-remove'); });
        if (!best) return leaves.length ? { toggle: false, remove: false } : null;
        best.box.setAttribute('data-vb-selftest-entry', '1');
        if (best.toggle) best.toggle.setAttribute('data-vb-selftest-toggle', '1');
        if (best.remove) best.remove.setAttribute('data-vb-selftest-remove', '1');
        return { toggle: !!best.toggle, remove: !!best.remove };
    }, token, DONE.source, DELETE.source).catch(() => null);
}

// the state of the entry the second action changed: its text, classes and checkbox states
const entryState = (page) => page.evaluate(() => {
    const e = document.querySelector('[data-vb-selftest-entry]');
    if (!e) return null;
    const marks = [e, ...e.querySelectorAll('*')].map((x) => `${typeof x.className === 'string' ? x.className : ''}|${x.checked || ''}|${x.getAttribute('aria-checked') || ''}|${x.getAttribute('aria-pressed') || ''}|${x.style?.textDecoration || ''}`).join(';');
    return `${e.innerText}#${marks}`;
}).catch(() => null);

// the same entry after the page drew it again (or after a reload): found again by its text
async function refind(page, token) {
    const found = await entryControls(page, token);
    if (!found) return null;
    return entryState(page);
}

// the text values that the add put into localStorage (an app that keeps its data in the browser): an entry made from a suggestion
// carries the suggestion's name, not the one typed
function newStrings(before, after) {
    const walk = (v, out) => { if (typeof v === 'string') { const t = v.trim(); if (t.length >= 3 && t.length < 200) out.add(t); } else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, out)); return out; };
    const all = (s) => { const out = new Set(); try { for (const [, v] of JSON.parse(s || '[]')) { try { walk(JSON.parse(v), out); } catch { walk(v, out); } } } catch { /* unreadable */ } return out; };
    const old = all(before);
    return [...all(after)].filter((v) => !old.has(v));
}

const occurrences = (text, token) => String(text || '').split(token).length - 1;

// an app's own "Are you sure?" box (not window.confirm): press its confirming button when one appeared
const CONFIRM = /^\s*(yes|ok|confirm|delete|remove|sí|si|eliminar|borrar|oui|supprimer|ja|löschen|sim|excluir|apagar|да|удалить|はい|削除|确定|删除|예|삭제|evet|sil|ya|hapus)\b/i;
const confirmInPage = (page) => page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const open = [...document.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],.modal,.dialog')].filter((d) => { const r = d.getBoundingClientRect(); return r.width && r.height; });
    for (const d of open) {
        const b = [...d.querySelectorAll('button,[role=button]')].find((x) => re.test((x.innerText || x.getAttribute('aria-label') || '').trim()));
        if (b) { b.click(); return true; }
    }
    return false;
}, CONFIRM.source).catch(() => false);


// fill() puts a date in the past; booking forms refuse those, so dates are moved to a week from now (within min/max when set)
export async function fillForPhone(page, name) {
    await fill(page, name);
    await page.evaluate(() => {
        const d = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
        document.querySelectorAll('input[type=date]').forEach((i) => {
            let v = d;
            if (i.min && v < i.min) v = i.min;
            if (i.max && v > i.max) v = i.max;
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            set.call(i, v);
            i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true }));
        });
    }).catch(() => {});
}

// Fills only the fields that are shown and still empty. Pressing "Add" often opens a form and clears it; filling every field again would
// also fire the change events of fields already set (a date that clears the time slot picked for it).
export async function fillEmpty(page, name) {
    await page.evaluate((name) => {
        const future = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
        const shown = (i) => { const r = i.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]):not([type=color]):not([type=range]):not([name=vb_hp]),textarea').forEach((i) => {
            if (!shown(i) || i.disabled || i.readOnly || String(i.value || '').trim()) return;
            const t = (i.type || '').toLowerCase();
            let v = t === 'number' ? '2' : t === 'email' ? 'ana@example.test' : t === 'tel' ? '5550100' : t === 'date' ? future : t === 'time' ? '12:30' : t === 'password' ? 'Passw0rd!' : t === 'url' ? 'https://example.test' : name;
            if (t === 'date') { if (i.min && v < i.min) v = i.min; if (i.max && v > i.max) v = i.max; }
            const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value')?.set;
            if (set) set.call(i, v); else i.value = v;
            i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true }));
        });
        document.querySelectorAll('select').forEach((s) => { if (shown(s) && !s.value && s.options.length > 1) { s.selectedIndex = 1; s.dispatchEvent(new Event('change', { bubbles: true })); } });
    }, name).catch(() => {});
}

// Sends each shown form that has a filled field with its own submit button, instead of pressing every "Add" on the page again: the
// button that opened the form would open it afresh and clear it. Returns the labels pressed (empty when no such form).
export const submitForms = (page) => page.evaluate(() => {
    const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const out = [];
    for (const f of document.querySelectorAll('form')) {
        if (!shown(f) || ![...f.querySelectorAll('input,textarea')].some((i) => shown(i) && !['checkbox', 'radio', 'hidden', 'color', 'range'].includes(i.type) && String(i.value || '').trim())) continue;
        const b = [...f.querySelectorAll('button,input[type=submit]')].find((x) => shown(x) && !x.disabled && (x.type === 'submit' || (x.tagName === 'BUTTON' && !x.getAttribute('type'))));
        if (!b) continue;
        b.click();
        out.push((b.getAttribute('aria-label') || b.innerText || b.value || '').trim().slice(0, 60) || '(unlabelled)');
    }
    return out;
}).catch(() => []);

/** Picks the first choice of each group of choice buttons (service cards, time slots, sizes) and the first radio of each name. */
export async function completeForm(page) {
    for (let round = 0; round < 2; round++) {
        await page.evaluate((mainSrc, skipSrc) => {
            const main = new RegExp(mainSrc, 'i'); const skip = new RegExp(skipSrc, 'i');
            const seen = new Set();
            document.querySelectorAll('input[type=radio]').forEach((r) => { if (!seen.has(r.name)) { seen.add(r.name); if (!document.querySelector(`input[type=radio][name="${CSS.escape(r.name)}"]:checked`)) r.click(); } });
            const groups = new Map();
            for (const b of document.querySelectorAll('button,[role=button],[role=radio],[role=option]')) {
                const r = b.getBoundingClientRect();
                const label = (b.getAttribute('aria-label') || b.innerText || '').trim();
                if (!r.width || !r.height || b.disabled || b.getAttribute('aria-disabled') === 'true' || b.getAttribute('type') === 'submit' || main.test(label) || skip.test(label) || b.closest('nav,header,footer')) continue;
                const list = groups.get(b.parentElement) || [];
                list.push(b); groups.set(b.parentElement, list);
            }
            for (const list of groups.values()) {
                if (list.length < 2 || list.some((b) => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-selected') === 'true' || /\b(selected|active|chosen)\b/.test(typeof b.className === 'string' ? b.className : ''))) continue;
                list[0].click();
            }
        }, MAIN.source, SKIP.source).catch(() => {});
        await sleep(400);
    }
}

/** One run of every item. Returns { kind, ran, items, code? }. */
export async function runSelfTest(files, { kind, spec = null, expectNumber = null, usesAi = false, chrome = process.env.CHROME_PATH, timeoutMs = 60000 } = {}) {
    if (!chrome) return { kind, ran: false, code: 'no_browser', items: [] };
    let puppeteer;
    try { puppeteer = (await import('puppeteer-core')).default; } catch { return { kind, ran: false, code: 'no_browser', items: [] }; }
    const runFiles = { ...files };
    if (runFiles['vibe.js']) runFiles['vibe.js'] += FLOW_SCRIPT;
    const items = [];
    let browser;
    const run = async () => {
        browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: LAUNCH_ARGS });
        const ctx = async () => browser.createBrowserContext();
        const store = createFlowStore(spec);

        // opens + fits, on a page of its own with no data
        {
            const errs = [];
            const page = await openPage(await ctx(), runFiles, { store: createFlowStore(spec), who: 'visitor-z', phone: true, errors: errs });
            await sleep(300);
            const shot = await snapshot(page);
            const bad = appErrors(errs);
            if (bad.length) items.push(item('opens', 'failed', 'page_error', bad[0]));
            else if (!shot.text.trim() && !shot.canvases) items.push(item('opens', 'failed', 'blank_screen'));
            else items.push(item('opens', 'passed', 'opens_ok'));
            const wide = await overflow(page);
            items.push(wide > 8 ? item('fits', 'failed', 'too_wide', `${Math.round(wide)}px wider than a 390px screen`) : item('fits', 'passed', 'fits_phone'));
        }

        if (kind === 'persist') {
            const errs = [];
            const context = await ctx();
            const page = await openPage(context, runFiles, { store, who: 'visitor-a', phone: true, errors: errs, acceptDialogs: true });
            const t0 = (await snapshot(page)).text;
            const stored = () => page.evaluate(() => { try { return JSON.stringify(Object.entries(localStorage).sort()); } catch (e) { return ''; } }).catch(() => '');
            const ls0 = await stored();
            // saved: a row in the app's tables, or anything written to localStorage (the add button may also fail a form check)
            const wrote = async () => Object.values(store.rows).flat().some((r) => r.__by === 'visitor-a') || (await stored()) !== ls0;
            await fillForPhone(page, TOKEN);
            let pressed = await press(page, MAIN, 6);
            await sleep(500);
            if (pressed.length && !(await wrote())) {
                // the add button opened a form and cleared it, or the form has choices (a service, a time slot, a size): fill what is still
                // empty after picking the first of each choice, then send the form itself (pressing every "Add" again would reopen and clear it)
                // choices first: a suggestion chip may fill the form afresh, and what it leaves empty is filled after it
                await completeForm(page);
                await fillEmpty(page, TOKEN);
                const sent = await submitForms(page);
                pressed = [...pressed, ...(sent.length ? sent : await press(page, MAIN, 6))];
                await sleep(600);
            }
            const t1 = (await snapshot(page)).text;
            const added = [...lines(t1)].filter((l) => !lines(t0).has(l));
            const saved = await wrote();
            if (!pressed.length) items.push(item('main', 'not_tested', 'no_add_button'));
            else if (!saved) items.push(item('main', 'not_tested', usesAi ? 'needs_ai_reply' : 'form_not_completed'));
            else {
                await page.reload({ waitUntil: 'load', timeout: 12000 });
                await sleep(800);
                const t2 = (await snapshot(page)).text;
                const showedToken = t1.includes(TOKEN);
                // a line that appeared after adding, is shown again after the reload and holds a value of the saved row: the entry was
                // read back (a list may show the service and time but not the name typed, which only a summary above the form showed)
                const values = [...Object.values(store.rows).flat().filter((r) => r.__by === 'visitor-a')
                    .flatMap((r) => Object.entries(r).filter(([k, v]) => !['id', 'user_id', 'created_at', 'updated_at', '__by'].includes(k) && typeof v === 'string' && v.trim().length >= 3).map(([, v]) => v.trim())),
                    ...newStrings(ls0, await stored())];
                const afterLines = lines(t2);
                const rowLine = added.find((l) => afterLines.has(l) && values.some((v) => l.includes(v)));
                const kept = t2.includes(TOKEN) || !!rowLine || (!showedToken && added.length > 0 && added.filter((l) => t2.includes(l)).length * 2 >= added.length);
                if (kept) items.push(item('main', 'passed', 'kept_after_reload'));
                else if (!showedToken && !added.length) items.push(item('main', 'not_tested', 'entry_not_shown'));
                else items.push(usesAi ? item('main', 'not_tested', 'needs_ai_reply') : item('main', 'failed', 'lost_after_reload', pressed[0]));
                // second: mark the entry done (or delete it), reload, see that it stayed that way
                // found by the name typed, or else by the saved value on the line that came back
                const anchor = t2.includes(TOKEN) ? TOKEN : rowLine && values.filter((v) => rowLine.includes(v)).sort((x, y) => y.length - x.length)[0];
                const found = kept && anchor ? await entryControls(page, anchor) : null;
                if (!found || (!found.toggle && !found.remove)) items.push(item('second', 'not_tested', 'no_second_action'));
                else if (found.toggle) {
                    const before = await entryState(page);
                    await page.click('[data-vb-selftest-toggle]').catch(() => page.evaluate(() => document.querySelector('[data-vb-selftest-toggle]')?.click()));
                    await sleep(500);
                    // the list is often drawn again after a click, so the entry is found again by its text
                    const after = await refind(page, anchor);
                    if (!after || after === before) items.push(item('second', 'not_tested', 'toggle_no_change'));
                    else {
                        await page.reload({ waitUntil: 'load', timeout: 12000 });
                        await sleep(800);
                        const again = await refind(page, anchor);
                        items.push(again && again !== before ? item('second', 'passed', 'toggle_kept') : item('second', 'failed', 'toggle_lost'));
                    }
                } else {
                    // the name can also show elsewhere (a stock alert, a summary): deleting must make it show fewer times
                    const shownBefore = occurrences((await snapshot(page)).text, anchor);
                    await page.evaluate(() => document.querySelector('[data-vb-selftest-remove]')?.click());
                    await sleep(400);
                    await confirmInPage(page);
                    await sleep(400);
                    const shownAfter = occurrences((await snapshot(page)).text, anchor);
                    if (shownAfter >= shownBefore) items.push(item('second', 'not_tested', 'delete_no_change'));
                    else {
                        await page.reload({ waitUntil: 'load', timeout: 12000 });
                        await sleep(800);
                        items.push(occurrences((await snapshot(page)).text, anchor) > shownAfter ? item('second', 'failed', 'delete_lost') : item('second', 'passed', 'delete_kept'));
                    }
                }
            }
            const bad = appErrors(errs);
            if (bad.length && !items.some((i) => i.id === 'main' && i.status === 'failed')) {
                const at = items.findIndex((i) => i.id === 'main');
                items[at] = item('main', 'failed', 'error_on_press', bad[0]);
            }
            return;
        }

        if (kind === 'shared') {
            const sharedRows = (who) => Object.entries(store.rows).filter(([t]) => ['public_read', 'guest', 'authenticated'].includes(spec?.tables?.[t]?.access)).flatMap(([, rs]) => rs).filter((r) => r.__by === who);
            const errs = [];
            const a = await openPage(await ctx(), runFiles, { store, who: 'visitor-a', phone: true, errors: errs });
            await fill(a, TOKEN);
            await press(a, null, 30);
            await sleep(600);
            if (!sharedRows('visitor-a').length) {
                items.push(item('main', Object.values(store.rows).flat().length ? 'failed' : 'not_tested', Object.values(store.rows).flat().length ? 'added_privately' : 'nothing_added'));
                items.push(item('second', 'not_tested', 'second_not_tried'));
                return;
            }
            const empty = await openPage(await ctx(), runFiles, { store: createFlowStore(spec), who: 'visitor-b', phone: true });
            const blank = await shownText(empty);
            const bContext = await ctx();
            const b = await openPage(bContext, runFiles, { store, who: 'visitor-b', phone: true, errors: errs });
            await sleep(400);
            const bSees = await shownText(b);
            const fetched = store.seen.some((s) => s.who === 'visitor-b' && s.by === 'visitor-a');
            const sees = fetched && (bSees.includes(TOKEN) || bSees !== blank);
            items.push(sees ? item('main', 'passed', 'second_visitor_sees') : item('main', 'failed', fetched ? 'second_visitor_not_shown' : 'second_visitor_not_fetched'));
            // second: the second visitor adds too, and the first sees it after opening the app again
            const aBefore = await shownText(a);
            await fill(b, TOKEN_B);
            await press(b, null, 30);
            await sleep(600);
            if (!sharedRows('visitor-b').length) items.push(item('second', 'not_tested', 'second_not_added'));
            else {
                const seenBefore = store.seen.length;
                const a2 = await openPage(await ctx(), runFiles, { store, who: 'visitor-a', phone: true });
                await sleep(400);
                const aAfter = await shownText(a2);
                const back = store.seen.slice(seenBefore).some((s) => s.who === 'visitor-a' && s.by === 'visitor-b');
                items.push(back && (aAfter.includes(TOKEN_B) || aAfter !== aBefore) ? item('second', 'passed', 'both_ways') : item('second', 'failed', back ? 'first_not_shown' : 'first_not_fetched'));
            }
            return;
        }

        if (kind === 'whatsapp') {
            const waSeen = [];
            browser.on('targetcreated', (t) => { try { if (WA_URL.test(t.url())) waSeen.push(t.url()); } catch { /* ignore */ } });
            const errs = [];
            const page = await openPage(browser.defaultBrowserContext(), runFiles, { waSeen, phone: true, errors: errs });
            const before = await shownText(page);
            const added = await press(page, /add|\+|buy|cart|bag|añadir|agregar|adicionar|ajouter|hinzufügen|aggiungi|tambah|ekle/i, 4);
            await sleep(300);
            const afterAdd = await shownText(page);
            await fill(page, TOKEN);
            // the WhatsApp button first (a cart can have many "Add to order" buttons before it), twice for a two-step checkout,
            // then any order button
            const waLinks = () => page.evaluate(() => [...(window.__vbWa || []), ...[...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => /wa\.me|whatsapp\.com/i.test(h))]).catch(() => []);
            for (const want of [WHATSAPP_BUTTON, WHATSAPP_BUTTON, ORDER_NOT_ADD, ORDER_NOT_ADD]) {
                if (waSeen.length || (await waLinks()).length) break;
                await press(page, want, 6);
                await sleep(400);
            }
            const inPage = await page.evaluate(() => [...(window.__vbWa || []), ...[...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => /wa\.me|whatsapp\.com/i.test(h))]).catch(() => []);
            const links = [...waSeen, ...inPage].map(readWhatsAppUrl).filter(Boolean);
            const withText = links.filter((l) => l.text.trim());
            const good = withText.find((l) => !expectNumber || l.digits === expectNumber);
            if (!links.length) items.push(item('main', 'not_tested', 'no_whatsapp_link'));
            else if (good) items.push({ ...item('main', 'passed', 'whatsapp_link_ok'), number: good.digits });
            else items.push({ ...item('main', 'failed', withText.length ? 'whatsapp_wrong_number' : 'whatsapp_no_text', links[0].digits ? `+${links[0].digits}` : ''), number: links[0].digits });
            if (!added.length) items.push(item('second', 'not_tested', 'no_add_button'));
            else items.push(afterAdd !== before ? item('second', 'passed', 'cart_changes') : item('second', 'not_tested', 'cart_not_seen'));
            return;
        }

        // anything else: press the app's controls on a phone-sized screen and see that it responds without an error
        const errs = [];
        const page = await openPage(await ctx(), runFiles, { store, who: 'visitor-a', phone: true, errors: errs });
        await fill(page, TOKEN);
        const tried = await tryControls(page, errs);
        const broke = tried.find((t) => t.error);
        const moved = tried.filter((t) => t.changed && !t.error);
        if (!tried.length) items.push(item('main', 'not_tested', 'nothing_to_press'));
        else if (broke && !moved.length) items.push(item('main', 'failed', 'error_on_press', `${broke.label}: ${broke.error}`));
        else if (moved.length) items.push({ ...item('main', 'passed', 'controls_respond'), label: moved[0].label.slice(0, 40) });
        else items.push(item('main', 'not_tested', usesAi ? 'needs_ai_reply' : 'no_visible_change'));
        if (broke && moved.length) items.push(item('second', 'failed', 'error_on_press', `${broke.label}: ${broke.error}`));
        else if (moved.length >= 2) items.push({ ...item('second', 'passed', 'second_control_responds'), label: moved[1].label.slice(0, 40) });
        else items.push(item('second', 'not_tested', 'no_second_control'));
    };
    try {
        let timer;
        await Promise.race([run(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); })]).finally(() => clearTimeout(timer));
        // what did not get its turn before a timeout or an early return is not tested
        for (const id of ITEMS) if (!items.some((i) => i.id === id)) items.push(item(id, 'not_tested', 'not_reached'));
        return { kind, ran: true, items: ITEMS.map((id) => items.find((i) => i.id === id)) };
    } catch (e) {
        console.warn(`[selftest] could not run: ${String(e?.message || e).slice(0, 120)}`);
        return { kind, ran: false, code: e?.message === 'timeout' ? 'timeout' : 'harness_error', items: [] };
    } finally {
        try { await browser?.close(); } catch { /* ignore */ }
    }
}

// ---------------------------------------------------------------------------------------------------------------------- repair

// What each failure means, for the repair call (English, for the model only).
const FAILURE_TEXT = {
    page_error: 'The app throws an error when it is opened on a phone-sized screen',
    blank_screen: 'The app shows a blank screen on a phone-sized screen',
    too_wide: 'On a 390px-wide phone screen the page is wider than the screen, so the person has to scroll sideways',
    lost_after_reload: 'An entry was added (typed in the form, then the add button pressed), but after reloading the page it was gone: the data is not saved or not read back on load',
    error_on_press: 'Pressing a control on a phone-sized screen throws an error',
    added_privately: 'This app is shared by a group, but what one visitor added was saved where only that visitor can read it, so nobody else sees it',
    second_visitor_not_shown: 'A second visitor loaded what the first visitor added, but the screen did not show it',
    second_visitor_not_fetched: 'A second visitor opening the app did not load what the first visitor added',
    first_not_shown: 'The first visitor, opening the app again, loaded what a second visitor added but did not show it',
    first_not_fetched: 'The first visitor, opening the app again, did not load what a second visitor added',
    whatsapp_wrong_number: "The order opens a WhatsApp link to a number that is not the shop's number",
    whatsapp_no_text: 'The order opens a WhatsApp link without the order text filled in',
    toggle_lost: 'An entry was marked done (or its checkbox ticked), but after reloading the page it was no longer marked',
    delete_lost: 'An entry was deleted, but after reloading the page it was back',
};

export function repairMessages({ rules, prompt, files, failures }) {
    const asText = Object.entries(files).map(([p, c]) => `<file path="${p}">\n${c}\n</file>`).join('\n');
    const list = failures.map((f, i) => `${i + 1}. ${FAILURE_TEXT[f.code] || f.code}${f.detail ? ` (${f.detail})` : ''}.`).join('\n');
    return [
        { role: 'system', content: `${rules}${EDIT_FORMAT}` },
        { role: 'user', content: `A person asked for this web app: "${String(prompt).trim()}"

CURRENT FILES:
${asText}

A program opened the app at phone size (390x844, touch) in a headless browser, used it like a person would, and found:
${list}

Read the code and fix each real defect with the smallest edits that do it. Keep everything else exactly as it is. If the app is in fact right and the program was mistaken, reply with exactly: NO_CHANGE` },
    ];
}

const statusOf = (report, id) => report.items.find((i) => i.id === id)?.status;

/**
 * At most one repair call for the failed items, then the self-test again. The repaired files replace the build only when the gates
 * pass (check, scan), every item that passed still passes, and at least one failed item now passes.
 * Returns { files, report } with failed items marked repaired or not_repaired, and report.repair saying what happened.
 */
export async function repairOnce({ files, report, rerun, llm, model, rules, prompt, check, scan = null, deadline, now = () => Date.now(), maxTokens = 8000, minMs = 60000, watch = null }) {
    const failed = report.items.filter((i) => i.status === 'failed');
    if (!failed.length) return { files, report };
    const mark = (repair, after = null) => ({
        ...report,
        repair,
        items: report.items.map((i) => {
            if (i.status !== 'failed') return after?.items.find((x) => x.id === i.id) && after.items.find((x) => x.id === i.id).status !== 'failed' ? after.items.find((x) => x.id === i.id) : i;
            if (!after) return { ...i, status: 'not_repaired' };
            const a = after.items.find((x) => x.id === i.id);
            return a?.status === 'passed' ? { ...a, status: 'repaired', was: i.code } : { ...(a?.status === 'failed' ? a : i), status: 'not_repaired' };
        }),
    });
    if (!llm || !model || typeof llm.chat !== 'function') return { files, report: { ...report, repair: 'unavailable' } };
    if (deadline - now() < minMs) return { files, report: { ...report, repair: 'no_time' } };
    let res;
    try {
        res = await llm.chat({ model, messages: repairMessages({ rules, prompt, files, failures: failed }), maxTokens, deadline, timeoutMs: Math.max(10000, Math.min(150000, deadline - now() - 20000)), ...(watch && { watch }) }); // watch: the build's stall watch (lib/llm.js stallWatch)
    } catch (e) {
        return { files, report: { ...mark('provider_error'), costUsd: typeof e?.costUsd === 'number' ? e.costUsd : 0 } };
    }
    const costUsd = res?.costUsd || 0;
    const text = String(res?.text || '').trim();
    if (/^NO_CHANGE\b/.test(text)) return { files, report: { ...mark('no_change'), costUsd } };
    const edits = parseEdits(text);
    const applied = edits && edits.length ? applyEdits(files, edits) : { ok: false };
    if (!applied.ok) return { files, report: { ...mark('rejected_edits'), costUsd } };
    const merged = applied.files;
    try {
        const gate = await check(merged, { pass: 1 });
        // a soft problem (the draft works and ships anyway) does not stop the repair; a hard one does
        if (!(gate?.ok || gate?.soft) || (scan && !(await scan(merged)).ok)) return { files, report: { ...mark('rejected_checks'), costUsd } };
    } catch {
        return { files, report: { ...mark('rejected_checks'), costUsd } };
    }
    const after = await rerun(merged);
    if (!after?.ran) return { files, report: { ...mark('rejected_unproven'), costUsd } };
    const regressed = report.items.some((i) => i.status === 'passed' && statusOf(after, i.id) !== 'passed');
    const fixed = failed.some((i) => statusOf(after, i.id) === 'passed');
    if (regressed || !fixed) return { files, report: { ...mark(regressed ? 'rejected_worse' : 'rejected_not_better'), costUsd } };
    return { files: merged, report: { ...mark('adopted', after), costUsd } };
}

// --------------------------------------------------------------------------------------------------------------- whole step

const ENGLISH = new Set(['a', 'an', 'the', 'with', 'for', 'my', 'that', 'where', 'and', 'to', 'of', 'app', 'i', 'can', 'me', 'make', 'build', 'create', 'game', 'page', 'want', 'who', 'is', 'in', 'on']);
/** The request's language when it can be told (the API words the report in it), else null (the API then uses the app's language). */
export function requestLanguage(words) {
    const s = String(words || '');
    const lang = noticeLanguage(s);
    if (lang !== 'en') return lang;
    const tokens = s.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
    return tokens.filter((t) => ENGLISH.has(t)).length >= 2 ? 'en' : null;
}

/**
 * The self-test of a new build, with one repair when something failed.
 *   files: the build's own files. forRun(files): the files as the browser runs them. kind etc. as for lib/flowcheck.js.
 *   repair: { llm, model, rules, prompt, check, scan } or null (then failures are reported as they are).
 * Returns { files, report }. report: { v, ran, kind, lang, items, untested, repair?, ms, code? }. Never throws.
 */
export async function selfTestBuild({ files, forRun, slots = null, spec = null, words = '', repair = null, chrome = process.env.CHROME_PATH, maxMs = 150000, now = () => Date.now(), run = runSelfTest }) {
    const start = now();
    const deadline = start + maxMs;
    const kind = flowKind(files, { slots, spec }) || 'controls';
    const expectNumber = slots?.whatsapp && slots.whatsapp.mode !== 'copy' ? slots.whatsapp.number : null;
    const usesAi = /vibe\s*\.\s*ai\s*\.\s*(chat|ask)\s*\(/.test(ownCode(files));
    const opts = { kind: kind === 'controls' ? null : kind, spec, expectNumber, usesAi, chrome };
    const base = { v: 1, kind, lang: requestLanguage(words), untested: untestedFor(files, { kind, spec }) };
    try {
        const first = await run(forRun(files), opts);
        let report = { ...base, ran: first.ran, items: first.items, ...(first.code && { code: first.code }) };
        let out = files;
        if (first.ran && repair && first.items.some((i) => i.status === 'failed')) {
            const r = await repairOnce({ files, report, rerun: (f) => run(forRun(f), opts), deadline, now, ...repair });
            out = r.files;
            report = r.report;
        }
        return { files: out, report: { ...report, ms: now() - start } };
    } catch (e) {
        console.warn(`[selftest] left the build as it was: ${String(e?.message || e).slice(0, 120)}`);
        return { files, report: { ...base, ran: false, code: 'harness_error', items: [], ms: now() - start } };
    }
}

/** The record kept with the build outcome: codes only. */
export const selfTestRecord = (r) => (r ? { ran: r.ran, kind: r.kind, items: (r.items || []).map((i) => `${i.id}:${i.status}:${i.code}`), untested: r.untested, ...(r.repair && { repair: r.repair }), ms: r.ms } : undefined);
