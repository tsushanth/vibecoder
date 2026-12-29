// Runtime check: load the app in a headless browser, fill inputs, click every control, and report uncaught page errors.
// Fails open: if no browser is configured or the harness itself breaks, the build is not blocked.
import path from 'node:path';
import { staticChecks } from './checks.js';
import { payHonestProblems } from './payhonest.js';
import { injectSdk, loadVibeSdk, loadVibeVerifySdk, usesBackendSdk, usesDeviceSdk } from './vibe.js';
import { injectHooks, loadPackHooks } from './packhooks.js';
import { DEVICE_FAKE_SCRIPT, FAKE_SCRIPT } from './vibeFake.js';
import { PHONE } from './flowcheck.js';

const CONTROLS = 'button,[role=button],input[type=submit],a[href^="#"],[onclick]';

// The app under check is untrusted code. It is served from memory on a made-up web origin, so the browser gives it no access
// to local files, and nothing it requests leaves the browser.
export const CHECK_ORIGIN = 'https://app.check.invalid';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
// All traffic, loopback included, goes to a proxy that does not exist. This also covers what request interception does not
// see (WebSockets, pop-ups, workers).
export const LAUNCH_ARGS = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'];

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

// A broken value a person can see: the app runs without an error and still shows it (a timer reading NaN:NaN).
const BROKEN_VALUE = String.raw`[^\n]{0,40}(?<![A-Za-z])(?:NaN(?![oO])|Invalid Date|\[object Object\])[^\n]{0,20}`;

export async function brokenOnScreen(page) {
    return page.evaluate((source) => {
        const m = `${document.title}\n${document.body ? document.body.innerText : ''}`.match(new RegExp(source));
        return m ? m[0].trim().slice(0, 60) : null;
    }, BROKEN_VALUE).catch(() => null);
}

/** " (index.html line 12)" for an error thrown by one of the app's own files, or ''. */
export function placeInApp(e, files) {
    const at = String(e?.stack || '').split(`${CHECK_ORIGIN}/`)[1]?.match(/^([\w./-]*):(\d+):\d+/);
    const name = at && (at[1] || 'index.html');
    return name && !/^vibe(data|-hooks)?\.js$/.test(name) && Object.hasOwn(files, name) ? ` (${name} line ${at[2]})` : '';
}

/** True when the page shows nothing a person can see: no text, and no picture, canvas or video of any size. */
export async function blankPage(page) {
    return page.evaluate(() => {
        if (!document.body) return true;
        if (document.body.innerText.trim()) return false;
        return ![...document.querySelectorAll('canvas,svg,img,video,iframe')].some((e) => { const r = e.getBoundingClientRect(); return r.width > 40 && r.height > 40; });
    }).catch(() => false);
}

export const BLANK_SIGNED_OUT = 'the page is blank for a first-time visitor who is not signed in: nothing shows until someone signs in, so a new visitor sees an empty page. When vibe.auth.user() resolves null (and before any vibe.auth.onChange call), show the sign-in screen or the part of the app open to everyone';
export const BLANK_ON_LOAD = 'the page is blank when it loads: no text or picture is shown. Make the first screen visible without waiting for an event that may never come';

export const SIGNIN_WALL = 'a first-time visitor who is not signed in sees only a sign-in screen, but every table of this app is meant for visitors (guest, inbox, submit or maker_write) and the request never asked for accounts. Show the app itself to everyone who opens the link (the menu, products, list, board or form); ask for sign-in only at the one step that needs it (sending into an inbox table), keep what they already typed, and never put the whole app behind sign-in';

/** True when every table of the app's schema is one a visitor uses without an account of their own: such an app must not open on a sign-in screen. */
export function visitorTablesOnly(files) {
    try {
        const tables = Object.values(JSON.parse(files['vibe.schema.json'] || '{}').tables || {});
        return tables.length > 0 && tables.every((t) => ['guest', 'inbox', 'submit', 'maker_write'].includes(t?.access));
    } catch { return false; }
}

/** True when the page is little more than a sign-in form: short text with an email field or a Google button showing. */
export async function signInOnly(page) {
    return page.evaluate(() => {
        const shown = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
        const text = (document.body?.innerText || '').replace(/Built with VibeBuild[\s\S]*$/, '').trim();
        if (text.length > 500) return false;
        const email = [...document.querySelectorAll('input[type=email], input[autocomplete=email], input[name*=mail i], input[id*=mail i]')].some(shown);
        const google = [...document.querySelectorAll('button, a')].some((b) => shown(b) && /google/i.test(b.textContent || ''));
        return email || google;
    }).catch(() => false);
}

/** The first-visitor pass: the app opened by someone who has never signed in (the main pass runs signed in, as the maker). */
async function firstVisitorProblems(browser, files) {
    const page = await browser.newPage();
    try {
        await serveFromMemory(page, files);
        await page.evaluateOnNewDocument(() => { window.__vbSignedOut = true; });
        page.on('dialog', (d) => d.dismiss().catch(() => {}));
        await page.goto(`${CHECK_ORIGIN}/index.html`, { waitUntil: 'load', timeout: 12000 });
        await new Promise((r) => setTimeout(r, 1200));
        if (await blankPage(page)) return [BLANK_SIGNED_OUT];
        return visitorTablesOnly(files) && (await signInOnly(page)) ? [SIGNIN_WALL] : [];
    } finally {
        await page.close().catch(() => {});
    }
}

// Phone-size pass (RiddleVerse games, `phone: true`): a page wider than the phone cuts the game off and makes the player scroll
// sideways. Soft, like the screen check: it is repaired once and never costs the person their game.
export const TOO_WIDE = (px) => `on a phone screen (390 px wide) the page is ${px} px wide, so part of it is cut off and the player has to scroll sideways. Make the layout fit the screen width: size the board or canvas from window.innerWidth, use max-width: 100% and no fixed widths over 390 px`;
export const NO_VIEWPORT = 'on a phone the page is laid out about 980 px wide and shrunk to fit, so everything is tiny: there is no mobile viewport tag. Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the <head>';
/** What does not fit a phone: a missing viewport tag (the phone lays the page out at desktop width) or a page wider than the screen. */
export async function phoneFitProblems(page) {
    const r = await page.evaluate(() => {
        // clientWidth is the layout width (390 with a viewport tag); innerWidth grows when the phone zooms out to show a wide page
        const w = document.documentElement.clientWidth;
        const sw = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
        const vp = document.querySelector('meta[name="viewport" i]');
        return { w, sw, tag: !!vp && /width\s*=\s*device-width/i.test(vp.getAttribute('content') || '') };
    }).catch(() => null);
    if (!r) return [];
    if (!r.tag && r.w > 500) return [NO_VIEWPORT];
    return r.sw > r.w + 8 ? [TOO_WIDE(r.sw)] : [];
}

/** screen: an array to collect broken values seen on screen (nothing is looked for without it). */
// `status`, when given, is filled with what the check could do: browser 'passed', 'failed' or 'unavailable' (and a reason). It never
// changes the problems returned.
export async function runtimeProblems(files, { chrome = process.env.CHROME_PATH, timeoutMs = 25000, maxClicks = 40, screen = null, status = null, phone = false } = {}) {
    const mark = (browser, reason) => { if (status) { status.browser = browser; if (reason) status.reason = reason; else delete status.reason; } };
    if (!chrome) { mark('unavailable', 'no_browser'); return []; }
    let puppeteer;
    try { puppeteer = (await import('puppeteer-core')).default; } catch { console.warn('[browsercheck] puppeteer-core missing, build not checked'); mark('unavailable', 'no_library'); return []; }
    let browser;
    const errs = [];
    try {
        browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: LAUNCH_ARGS });
        const page = await browser.newPage();
        if (phone) { await page.setViewport(PHONE.viewport); await page.setUserAgent(PHONE.userAgent); }
        await serveFromMemory(page, files);
        page.on('pageerror', (e) => errs.push(`${String(e.message).slice(0, 120)}${placeInApp(e, files)}`));
        // unhandled promise rejections from the vibe SDK (e.g. an unguarded vibe.ai.ask) are real bugs; other rejections (audio.play and friends) are not reported
        await page.evaluateOnNewDocument(() => { window.__vbRej = []; window.addEventListener('unhandledrejection', (e) => { window.__vbRej.push(String((e.reason && e.reason.message) || e.reason).slice(0, 120)); }); });
        page.on('dialog', (d) => d.dismiss().catch(() => {}));
        const work = (async () => {
            await page.goto(`${CHECK_ORIGIN}/index.html`, { waitUntil: 'load', timeout: 12000 });
            await new Promise((r) => setTimeout(r, 400));
            // a page that shows nothing is broken even without an error (the 18 Dec French salon: blank for every visitor)
            if (!errs.length && await blankPage(page)) { await new Promise((r) => setTimeout(r, 1200)); if (!errs.length && await blankPage(page)) errs.push(BLANK_ON_LOAD); }
            if (!errs.length && files['vibe.js'] && /installFake/.test(files['vibe.js'])) errs.push(...await firstVisitorProblems(browser, files));
            if (phone && screen && !errs.length) screen.push(...await phoneFitProblems(page));
            const seen = new Set();
            const look = async (when) => {
                if (!screen || screen.length >= 2) return;
                const value = await brokenOnScreen(page);
                if (!value || seen.has(value)) return;
                seen.add(value);
                screen.push(`the screen shows "${value}" ${when}. Fix the cause: a value read under the wrong name, or used without being checked (if that text is meant to be there, leave it)`);
            };
            await look('when the page loads');
            await page.evaluate(() => {
                document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]):not([name=vb_hp]),textarea').forEach((i) => {
                    const t = i.type;
                    i.value = t === 'number' ? '5' : t === 'email' ? 'a@b.co' : t === 'date' ? '2026-01-15' : t === 'password' ? 'Passw0rd!' : 'Test';
                    i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true }));
                });
                document.querySelectorAll('select').forEach((s) => { if (s.options.length > 1) s.selectedIndex = 1; s.dispatchEvent(new Event('change', { bubbles: true })); });
            });
            const total = await page.evaluate((sel) => document.querySelectorAll(sel).length, CONTROLS);
            for (let i = 0; i < Math.min(total, maxClicks); i++) {
                const pressed = await page.evaluate((sel, i) => { const e = document.querySelectorAll(sel)[i]; const r = e && e.getBoundingClientRect(); if (!r || !r.width || !r.height) return null; const label = (e.getAttribute('aria-label') || e.innerText || e.value || e.id || 'a control').trim().slice(0, 40); e.click(); return label; }, CONTROLS, i).catch(() => null);
                await new Promise((r) => setTimeout(r, 50));
                if (pressed !== null) await look(`after pressing "${pressed}"`);
            }
            if (files['vibe.js']) {
                await new Promise((r) => setTimeout(r, 900)); // let in-flight SDK calls settle
                for (const m of await page.evaluate(() => window.__vbRej || [])) {
                    if (!/^vibe/i.test(m)) continue;
                    const hinted = `unhandled promise rejection from the vibe SDK: ${m}. Catch errors from vibe.api and vibe.ai (and from vibe.auth, vibe.db, vibe.storage, vibe.pay, vibe.notify and vibe.device calls) and show a friendly message`;
                    const dup = errs.findIndex((e) => e.includes(m)); // Chrome may already have reported it as a page error
                    if (dup >= 0) errs[dup] = hinted; else errs.push(hinted);
                }
            }
        })();
        await Promise.race([work, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs))]);
    } catch (e) {
        if (!errs.length) { console.warn(`[browsercheck] unavailable, build not checked: ${String(e.message).slice(0, 120)}`); mark('unavailable', e?.message === 'timeout' ? 'timeout' : 'harness'); return []; } // harness trouble, not an app bug
    } finally {
        try { await browser?.close(); } catch { /* ignore */ }
    }
    mark(errs.length ? 'failed' : 'passed');
    return [...new Set(errs)].slice(0, 3).map((m) => `runtime error when the page loads or a control is clicked: ${m}`);
}

/** What the browser check of the delivered app came to, for the project row: undefined when no check ran. `unresolved` is the
 *  problems the delivered draft still had (a repair that did no better), so a failed last check is not reported as a pass. */
export function checkSummary(status, unresolved) {
    const browser = status?.browser;
    const picture = ['not_sent', 'image_unreadable', 'image_too_large'].includes(status?.picture) ? status.picture : undefined;
    if (!['passed', 'failed', 'unavailable', 'not_run'].includes(browser)) return picture ? { picture } : undefined;
    const left = Array.isArray(unresolved) ? unresolved.length : 0;
    return { ...(picture && { picture }), browser: left && browser === 'passed' ? 'failed' : browser, ...(status.reason && { reason: status.reason }), unresolved: left };
}

/** The files the browser check loads: the app as it will ship, plus the real SDK. Accounts, tables and uploads run against an
 *  in-memory fake in the check, so no network call is made and none can fail the app. vibe.api and vibe.ai stay real. */
export function filesForRun(files, { vibe = false, sdk = loadVibeSdk(), packs = false, verify = false, verifySdk = verify ? loadVibeVerifySdk() : null, authCode = false } = {}) {
    const out = injectHooks(injectSdk(files, { sdk, enabled: vibe, verifySdk, authCode }), { hooks: packs ? loadPackHooks() : null, enabled: packs });
    if (out['vibe.js'] && usesBackendSdk(files, { verify })) out['vibe.js'] += FAKE_SCRIPT;
    if (out['vibe.js'] && usesDeviceSdk(files)) out['vibe.js'] += DEVICE_FAKE_SCRIPT;
    return out;
}

/** Static checks first (cheap), then the browser check. Async; usable as generateApp's `check`.
 *  opts.vibe: the vibe proxy SDK is enabled. The browser check then runs the app with the real vibe.js injected. */
export async function fullChecks(files, opts = {}) {
    const { vibe = false, packs = false, packConfig, verify = false, screenValues = false, authCode = false, payHonest = false, payKnownText = '', payChangedPaths, runtime = runtimeProblems, ...runtimeOpts } = opts;
    const s = staticChecks(files, { vibe, packs, packConfig, verify });
    if (!s.ok) { if (runtimeOpts.status) { runtimeOpts.status.browser = 'not_run'; runtimeOpts.status.reason = 'static_checks'; } return s; }
    // honest payments (lib/payhonest.js, PH01..PH13): soft like the screen check, so they go through the repair pass but never cost the
    // creator the app; a draft that still has one ships (the publishing server's success-URL check backs up PH13)
    const honest = payHonest ? payHonestProblems(files, { enabled: true, knownText: payKnownText, changedPaths: payChangedPaths }) : [];
    const runFiles = filesForRun(files, { vibe, packs, verify, authCode });
    const screen = screenValues ? [] : null;
    const problems = await runtime(runFiles, { ...runtimeOpts, screen });
    if (problems.length) return { ok: false, hasApp: true, problems: [...problems, ...(screen || []), ...honest] };
    const soft = [...(screen || []), ...honest];
    return soft.length ? { ok: false, soft: true, hasApp: true, problems: soft } : s;
}
