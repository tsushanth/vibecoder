// The main-flow check: after a build passes its checks, try the one thing the app is for in a headless browser, and say honestly what
// was tried and what happened. No model call. Three flows:
//   - persist: type an entry, press the add button, reload the page: is the entry still there? (localStorage, or the app's own tables)
//   - shared: visitor A adds (votes), then visitor B opens the app in a separate browser profile: does B see what A added?
//   - whatsapp: press the shop's buttons: does an order open a wa.me link to the shop's number with the order text filled in?
// The app is untrusted code and runs exactly as in the build check (lib/browsercheck.js): served from memory on a made-up origin, every
// other request blocked. Tables run against an in-memory store held here, with the access rules of the real platform (an "owner" row is
// seen only by its author; public_read and guest rows by everyone). Off unless FLOW_CHECK_ENABLED is exactly "true".
import path from 'node:path';
import { noticeLanguage } from './devicenotice.js';

export const flowCheckOn = (env = process.env) => env.FLOW_CHECK_ENABLED === 'true';

// The same isolation as lib/browsercheck.js (kept here so this module stands alone on the build server, whose browsercheck.js is older).
export const CHECK_ORIGIN = 'https://app.check.invalid';
export const LAUNCH_ARGS = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
export async function serveFromMemory(page, files) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
        const answer = () => {
            const url = new URL(req.url());
            if (url.protocol === 'data:' || url.protocol === 'blob:') return req.continue();
            if (url.origin !== CHECK_ORIGIN) return req.abort('blockedbyclient');
            const name = decodeURIComponent(url.pathname.slice(1)) || 'index.html';
            if (!Object.hasOwn(files, name)) return req.respond({ status: 404, contentType: 'text/plain', body: 'not found' });
            return req.respond({ status: 200, contentType: `${TYPES[path.extname(name).toLowerCase()] || 'text/plain'}; charset=utf-8`, body: files[name] });
        };
        Promise.resolve().then(answer).catch(() => req.abort().catch(() => {}));
    });
}

export const TOKEN = 'Flowcheck Ana';
export const SKIP = /delet|remov|clear|reset|sign ?out|log ?out|cancel|close|undo|archive|borrar|eliminar|löschen|supprimer|excluir|apagar|limpar|elimina|rimuov|effacer|retirer|vider|entfern|leeren|zurücksetzen|удал|очист|сброс|убрать|hapus|bersihkan|हटा|मिटा|حذف|إزالة|ازالة|مسح|kaldır|\bsil\b|temizle|削除|消去|삭제|지우|删除|刪除|移除|清空|refresh|reload|actualizar|share|export|copy|import|dark|theme|light mode|×|✕|🗑/i;
export const ADD = /add|save|create|new|submit|track|log|done|vote|pick|choose|join|sign ?up|send|post|\+|añadir|agregar|guardar|votar|adicionar|salvar|ajouter|enregistrer|voter|hinzufügen|speichern|abstimmen/i;
export const ORDER = /whats ?app|order|send|checkout|place|buy|pedido|pedir|encomendar|commander|commande|bestell|ordina|sipariş|pesan/i;
export const CONTROLS = 'button,[role=button],input[type=submit],a[href^="#"],[onclick]';
export const WA_URL = /^https:\/\/(?:wa\.me|api\.whatsapp\.com|web\.whatsapp\.com|(?:www\.)?whatsapp\.com)\//i;

/** Which flow fits the app: 'whatsapp', 'shared', 'persist' or null (nothing to try). */
export function flowKind(files, { slots = null, spec = null } = {}) {
    if (slots?.whatsapp && slots.whatsapp.mode !== 'copy') return 'whatsapp';
    const tables = Object.values(spec?.tables || {});
    // a send to the maker (access "submit") is not seen again by the visitor after a reload, and by no other visitor: no flow here fits it
    if (tables.some((t) => t.access === 'submit')) return null;
    if (tables.some((t) => t.access === 'guest' || t.access === 'public_read')) return 'shared';
    const code = Object.entries(files || {}).filter(([p]) => /\.(html?|js)$/i.test(p) && p.split('/').pop() !== 'vibe.js').map(([, c]) => String(c)).join('\n');
    if (tables.length || /localStorage\s*\.\s*setItem|localStorage\[/.test(code)) {
        if (/<input|<textarea/i.test(code)) return 'persist';
    }
    return null;
}

/** The platform's data rules, in memory, shared by every visitor of one check. */
export function createFlowStore(spec) {
    const rows = {};
    let seq = 0;
    const tables = spec?.tables || {};
    const shared = (t) => ['public_read', 'guest', 'authenticated'].includes(tables[t]?.access);
    const seen = [];
    const match = (row, where) => (where || []).every((f) => {
        const a = row[f.col]; const b = f.val;
        switch (f.op) {
            case 'eq': return a === b; case 'neq': return a !== b; case 'gt': return a > b; case 'gte': return a >= b;
            case 'lt': return a < b; case 'lte': return a <= b; case 'in': return Array.isArray(b) && b.includes(a);
            case 'is_null': return (a === null || a === undefined) === (b !== false);
            default: return String(a ?? '').toLowerCase().includes(String(b ?? '').replace(/%/g, '').toLowerCase());
        }
    });
    const visible = (t, who) => (rows[t] || []).filter((r) => shared(t) || r.user_id === who);
    return {
        rows, seen,
        handle(who, req) {
            const t = req?.table;
            if (!tables[t]) return { error: 'unknown_table', status: 400 };
            if (tables[t].access === 'private') return { error: 'forbidden', status: 403 };
            const list = rows[t] || (rows[t] = []);
            const strip = (r) => { const { __by, ...rest } = r; return rest; };
            // a send to the maker: stored with no author; nobody reads it in the app but the maker (not a visitor here)
            if (tables[t].access === 'submit') {
                if (req.op !== 'submit') return { error: req.op === 'insert' ? 'use_submit' : 'unauthenticated', status: req.op === 'insert' ? 400 : 401 };
                const made = { ...(Array.isArray(req.rows) ? req.rows[0] : req.rows), id: `row-${++seq}`, user_id: null, created_at: new Date(Date.now() + seq).toISOString(), __by: who };
                list.push(made);
                return { id: made.id, created_at: made.created_at, receipt: `receipt-${made.id}`, count: 1 };
            }
            if (req.op === 'select') {
                let out = visible(t, who).filter((r) => match(r, req.where));
                for (const o of [...(req.order || [])].reverse()) out = [...out].sort((x, y) => (x[o.col] > y[o.col] ? 1 : x[o.col] < y[o.col] ? -1 : 0) * (o.dir === 'desc' ? -1 : 1));
                out = out.slice(req.offset || 0, (req.offset || 0) + (req.limit || 50));
                for (const r of out) if (r.__by !== who) seen.push({ who, by: r.__by, table: t });
                return { rows: out.map(strip) };
            }
            if (req.op === 'insert') {
                const made = (Array.isArray(req.rows) ? req.rows : [req.rows]).map((r) => ({ ...r, id: `row-${++seq}`, user_id: tables[t].access === 'guest' ? null : who, created_at: new Date(Date.now() + seq).toISOString(), __by: who }));
                list.push(...made);
                return { rows: made.map(strip), count: made.length };
            }
            const mine = list.filter((r) => r.__by === who && (tables[t].access !== 'guest' || r.user_id === who) && match(r, req.where));
            if (req.op === 'update') { for (const r of mine) Object.assign(r, req.set || {}); return { rows: mine.map(strip), count: mine.length }; }
            if (req.op === 'delete') { rows[t] = list.filter((r) => !mine.includes(r)); return { rows: mine.map(strip), count: mine.length }; }
            return { error: 'unknown_op', status: 400 };
        },
    };
}

// Runs inside the page after the in-memory fake (lib/vibeFake.js): vibe.db goes to the store above, and the visitor has their own id.
export const FLOW_SCRIPT = `
;(function(){try{var v=window.vibe;if(!v||!v.db||!window.__vbFlowDb)return;var who=window.__vbFlowWho||'visitor-a';
var call=function(req){return window.__vbFlowDb(who,req).then(function(r){if(r&&r.error){var e=new Error('vibe: '+r.error);e.status=r.status;e.code=r.error;throw e}return r})};
v.db.from=function(t){return{select:function(o){var q=o||{};return call({op:'select',table:t,where:q.where,order:q.order,limit:q.limit,offset:q.offset})},insert:function(r){return call({op:'insert',table:t,rows:r})},update:function(s,w){return call({op:'update',table:t,set:s,where:w})},delete:function(w){return call({op:'delete',table:t,where:w})},submit:function(r){return call({op:'submit',table:t,rows:[r]})},receipt:function(){return Promise.resolve(null)}}};
if(v.auth){var u={id:who,email:who+'@example.test'};v.auth.user=function(){return Promise.resolve(u)};v.auth.ready=Promise.resolve(u)}
}catch(e){}})();`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fill(page, name) {
    await page.evaluate((name) => {
        // never the hidden honeypot field (name="vb_hp") a person does not see: a check that fills it acts like a bot
        document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]):not([name=vb_hp]),textarea').forEach((i) => {
            const t = (i.type || '').toLowerCase();
            const v = t === 'number' || t === 'range' ? '2' : t === 'email' ? 'ana@example.test' : t === 'tel' ? '5550100' : t === 'date' ? '2026-01-15' : t === 'time' ? '12:30' : t === 'password' ? 'Passw0rd!' : t === 'url' ? 'https://example.test' : name;
            const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i), 'value')?.set;
            if (set) set.call(i, v); else i.value = v;
            i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true }));
        });
        document.querySelectorAll('select').forEach((s) => { if (s.options.length > 1 && !s.value) s.selectedIndex = 1; s.dispatchEvent(new Event('change', { bubbles: true })); });
    }, name);
}

/** Presses visible controls whose label matches `want` and not SKIP, in page order, at most `max`. Returns the labels pressed. */
export async function press(page, want, max = 30) {
    const pressed = [];
    const total = await page.evaluate((sel) => document.querySelectorAll(sel).length, CONTROLS).catch(() => 0);
    for (let i = 0; i < Math.min(total, 60) && pressed.length < max; i++) {
        const label = await page.evaluate((sel, i, want, skip) => {
            const e = document.querySelectorAll(sel)[i];
            if (!e) return null;
            const r = e.getBoundingClientRect();
            if (!r.width || !r.height || e.disabled) return null;
            const text = (e.getAttribute('aria-label') || e.innerText || e.value || e.title || e.id || '').trim().slice(0, 60);
            // a delete button often shows only "×" while its aria-label names the entry ("Milk remove"): both are checked
            const shown = (e.innerText || e.value || '').trim().slice(0, 60);
            if (new RegExp(skip, 'i').test(text) || new RegExp(skip, 'i').test(shown) || (want && !new RegExp(want, 'i').test(text))) return null;
            e.click();
            return text || '(unlabelled)';
        }, CONTROLS, i, want ? want.source : '', SKIP.source).catch(() => null);
        if (label !== null) { pressed.push(label); await sleep(60); }
    }
    return pressed;
}

export const bodyText = (page) => page.evaluate(() => `${document.body ? document.body.innerText : ''}\n${[...document.querySelectorAll('input,textarea')].map((i) => i.value).join('\n')}`).catch(() => '');
export const shownText = (page) => page.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => '');

/** phone: open at phone size (390x844, touch, a phone's user agent), as the self-test does; the main-flow check keeps the default. */
export const PHONE = Object.freeze({ viewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' });
export async function openPage(context, files, { store, who, waSeen, phone = false, errors = null, acceptDialogs = false }) {
    const page = await context.newPage();
    if (phone) { await page.setViewport(PHONE.viewport); await page.setUserAgent(PHONE.userAgent); }
    if (errors) page.on('pageerror', (e) => errors.push(String(e?.message || e).slice(0, 200)));
    await serveFromMemory(page, files);
    // a prompt() asks for something to type, usually the visitor's name: answer it like a person would.
    // Other dialogs (confirm, alert) are accepted only where the self-test confirms its own delete.
    page.on('dialog', (d) => (d.type() === 'prompt' ? d.accept(`Ana ${String(who || '').slice(-1).toUpperCase()}`.trim()) : acceptDialogs ? d.accept() : d.dismiss()).catch(() => {}));
    if (waSeen) {
        page.on('request', (req) => { if (WA_URL.test(req.url())) waSeen.push(req.url()); });
        await page.evaluateOnNewDocument(() => {
            const rec = (u) => { try { window.__vbWa = window.__vbWa || []; window.__vbWa.push(String(u)); } catch (e) { /* ignore */ } };
            window.open = function (u) { rec(u); return null; };
            document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[href]'); if (a && /whatsapp|wa\.me/i.test(a.href)) { rec(a.href); e.preventDefault(); } }, true);
            // a link made in code and clicked without being added to the page never reaches the document listener
            const click = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function () { if (/whatsapp|wa\.me/i.test(this.href)) { rec(this.href); return; } return click.call(this); };
            const assign = (u) => { if (/whatsapp|wa\.me/i.test(String(u))) rec(u); };
            try { const la = window.location.assign.bind(window.location); window.location.assign = (u) => { assign(u); if (!/whatsapp|wa\.me/i.test(String(u))) la(u); }; } catch (e) { /* not replaceable */ }
        });
    }
    if (store) {
        await page.exposeFunction('__vbFlowDb', (w, req) => store.handle(w, req));
        await page.evaluateOnNewDocument((w) => { window.__vbFlowWho = w; }, who);
    }
    await page.goto(`${CHECK_ORIGIN}/index.html`, { waitUntil: 'load', timeout: 12000 });
    await sleep(600);
    return page;
}

/** International digits and order text of a WhatsApp link, or null. */
export function readWhatsAppUrl(u) {
    let url;
    try { url = new URL(u); } catch { return null; }
    if (!WA_URL.test(url.href)) return null;
    const digits = (url.hostname === 'wa.me' ? url.pathname.slice(1).split('/')[0] : url.searchParams.get('phone') || '').replace(/\D/g, '');
    return { digits, text: url.searchParams.get('text') || '' };
}

/**
 * Tries the app's main flow. files: as the browser check runs them (filesForRun). Returns
 * { kind, ran, passed, code } where passed is true, false, or null (could not tell), and code says what happened.
 */
export async function flowCheck(files, { kind, spec = null, expectNumber = null, chrome = process.env.CHROME_PATH, timeoutMs = 30000 } = {}) {
    if (!kind) return { kind: null, ran: false, passed: null, code: 'nothing_to_try' };
    if (!chrome) return { kind, ran: false, passed: null, code: 'no_browser' };
    let puppeteer;
    try { puppeteer = (await import('puppeteer-core')).default; } catch { return { kind, ran: false, passed: null, code: 'no_browser' }; }
    const runFiles = { ...files };
    if (runFiles['vibe.js']) runFiles['vibe.js'] += FLOW_SCRIPT;
    let browser;
    const run = async () => {
        browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: LAUNCH_ARGS });
        if (kind === 'persist') {
            const store = createFlowStore(spec);
            const page = await openPage(browser.defaultBrowserContext(), runFiles, { store, who: 'visitor-a' });
            await fill(page, TOKEN);
            const pressed = await press(page, ADD, 6);
            await sleep(500);
            if (!(await bodyText(page)).includes(TOKEN)) return { passed: null, code: pressed.length ? 'entry_not_shown' : 'no_add_button' };
            await page.reload({ waitUntil: 'load', timeout: 12000 });
            await sleep(800);
            return (await shownText(page)).includes(TOKEN) ? { passed: true, code: 'kept_after_reload' } : { passed: false, code: 'lost_after_reload' };
        }
        if (kind === 'shared') {
            const store = createFlowStore(spec);
            const a = await openPage(await browser.createBrowserContext(), runFiles, { store, who: 'visitor-a' });
            await fill(a, TOKEN);
            await press(a, null, 30);
            await sleep(600);
            const added = Object.entries(store.rows).filter(([t]) => ['public_read', 'guest', 'authenticated'].includes(spec?.tables?.[t]?.access)).flatMap(([, rs]) => rs).filter((r) => r.__by === 'visitor-a');
            if (!added.length) return { passed: null, code: Object.values(store.rows).flat().length ? 'added_privately' : 'nothing_added' };
            // what a second visitor sees with no data at all, then with the first visitor's data
            const empty = await openPage(await browser.createBrowserContext(), runFiles, { store: createFlowStore(spec), who: 'visitor-b' });
            const before = await shownText(empty);
            const b = await openPage(await browser.createBrowserContext(), runFiles, { store, who: 'visitor-b' });
            await sleep(400);
            const after = await shownText(b);
            const fetched = store.seen.some((s) => s.who === 'visitor-b' && s.by === 'visitor-a');
            return fetched && (after.includes(TOKEN) || after !== before) ? { passed: true, code: 'second_visitor_sees' } : { passed: false, code: fetched ? 'second_visitor_not_shown' : 'second_visitor_not_fetched' };
        }
        // whatsapp
        const waSeen = [];
        browser.on('targetcreated', (t) => { try { if (WA_URL.test(t.url())) waSeen.push(t.url()); } catch { /* ignore */ } });
        const page = await openPage(browser.defaultBrowserContext(), runFiles, { waSeen });
        await press(page, /add|\+|buy|cart|bag|añadir|agregar|adicionar|ajouter|hinzufügen|aggiungi|tambah|ekle/i, 4);
        await fill(page, TOKEN);
        await press(page, ORDER, 6);
        await sleep(300);
        await press(page, ORDER, 6); // a two-step checkout: the first press opens the form, the second sends
        await sleep(400);
        const inPage = await page.evaluate(() => [...(window.__vbWa || []), ...[...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => /wa\.me|whatsapp\.com/i.test(h))]).catch(() => []);
        const links = [...waSeen, ...inPage].map(readWhatsAppUrl).filter(Boolean);
        const withText = links.filter((l) => l.text.trim());
        if (!links.length) return { passed: null, code: 'no_whatsapp_link' };
        const good = withText.find((l) => !expectNumber || l.digits === expectNumber);
        if (good) return { passed: true, code: 'whatsapp_link_ok', number: good.digits };
        return { passed: false, code: withText.length ? 'whatsapp_wrong_number' : 'whatsapp_no_text', number: links[0].digits };
    };
    try {
        const r = await Promise.race([run(), sleep(timeoutMs).then(() => { throw new Error('timeout'); })]);
        return { kind, ran: true, ...r };
    } catch (e) {
        console.warn(`[flowcheck] could not run: ${String(e?.message || e).slice(0, 120)}`);
        return { kind, ran: false, passed: null, code: 'harness_error' };
    } finally {
        try { await browser?.close(); } catch { /* ignore */ }
    }
}

// What the person is told. Hand-written; other languages get English.
const SAY = {
    en: {
        kept_after_reload: 'Checked automatically in a test browser: an entry was added and was still there after reloading the page.',
        lost_after_reload: 'The automatic check added an entry, but it was gone after reloading the page: saving may not work.',
        entry_not_shown: 'The automatic check pressed the add button but could not see the new entry, so saving was not checked.',
        no_add_button: 'The automatic check could not find how to add an entry, so saving was not checked.',
        second_visitor_sees: 'Checked automatically with two test visitors: what the first one added was seen by the second.',
        second_visitor_not_shown: 'The automatic check added an entry as one visitor; a second visitor loaded it but the screen did not show it.',
        second_visitor_not_fetched: 'The automatic check added an entry as one visitor, but a second visitor did not get it: sharing may not work.',
        added_privately: 'The automatic check added an entry, but only its author can read it: other people would not see it.',
        nothing_added: 'The automatic check could not find how to add an entry, so sharing between visitors was not checked.',
        whatsapp_link_ok: (n) => `Checked automatically: the order button builds a WhatsApp link to +${n} with the order text filled in. WhatsApp itself was not opened.`,
        whatsapp_wrong_number: (n) => `The automatic check found an order link to +${n}, which is not the shop's number.`,
        whatsapp_no_text: 'The automatic check found a WhatsApp link without the order text.',
        no_whatsapp_link: 'The automatic check could not reach a WhatsApp order link, so ordering was not checked.',
        not_run: 'The automatic check could not run this time, so nothing was tried automatically.',
    },
    es: {
        kept_after_reload: 'Comprobado automáticamente en un navegador de prueba: se añadió una entrada y seguía ahí después de recargar la página.',
        lost_after_reload: 'La comprobación automática añadió una entrada, pero desapareció al recargar la página: puede que no se guarde.',
        entry_not_shown: 'La comprobación automática pulsó el botón de añadir pero no vio la entrada nueva, así que no se comprobó el guardado.',
        no_add_button: 'La comprobación automática no encontró cómo añadir una entrada, así que no se comprobó el guardado.',
        second_visitor_sees: 'Comprobado automáticamente con dos visitantes de prueba: lo que añadió el primero lo vio el segundo.',
        second_visitor_not_shown: 'La comprobación automática añadió una entrada como un visitante; un segundo visitante la cargó pero la pantalla no la mostró.',
        second_visitor_not_fetched: 'La comprobación automática añadió una entrada como un visitante, pero un segundo visitante no la recibió.',
        added_privately: 'La comprobación automática añadió una entrada, pero solo su autor puede leerla: los demás no la verían.',
        nothing_added: 'La comprobación automática no encontró cómo añadir una entrada, así que no se comprobó que se comparta.',
        whatsapp_link_ok: (n) => `Comprobado automáticamente: el botón de pedido crea un enlace de WhatsApp a +${n} con el pedido escrito. WhatsApp no se abrió.`,
        whatsapp_wrong_number: (n) => `La comprobación automática encontró un enlace de pedido a +${n}, que no es el número de la tienda.`,
        whatsapp_no_text: 'La comprobación automática encontró un enlace de WhatsApp sin el texto del pedido.',
        no_whatsapp_link: 'La comprobación automática no llegó a un enlace de pedido por WhatsApp, así que no se comprobó.',
        not_run: 'La comprobación automática no pudo ejecutarse esta vez, así que no se probó nada automáticamente.',
    },
};

/** One honest sentence about the flow check, in the request's language when we have it, or null when there was nothing to try. */
export function flowSentence(result, words) {
    if (!result || !result.kind) return null;
    const t = SAY[noticeLanguage(words)] || SAY.en;
    if (!result.ran) return t.not_run;
    const s = t[result.code] || null;
    return typeof s === 'function' ? s(result.number || '') : s;
}

/** Notes with the flow check's sentence put first in "unchecked" (what the person reads under "Not checked yet"). */
export function withFlowNote(notes, result, words) {
    const s = flowSentence(result, words);
    if (!s) return notes;
    const rest = notes?.unchecked && !notes.unchecked.includes(s) ? ` ${notes.unchecked}` : '';
    return { ...(notes || {}), unchecked: `${s}${rest}`.trim() };
}

/** The record kept with the build outcome (codes only). */
export const flowRecord = (r) => (r && r.kind ? { kind: r.kind, ran: r.ran, passed: r.passed, code: r.code } : undefined);
