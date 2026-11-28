// Post-build smoke check: what "ready" is allowed to mean beyond "a file was produced".
//
// The browser check in browsercheck.js already loads the finished app, fills the inputs, clicks every control and fails on page
// errors. This module adds the two things it could not say: the page actually shows something (not blank), and, for an app that
// should run on the platform backend, that the app really called vibe.auth and vibe.db during the run. Those calls go to the
// in-memory stand-in (vibeFake.js), never to the network, so this is a dry run: it proves the app reaches the SDK, not that the
// platform is up. Everything here is a code or a count: no page text and no prompt ever leaves the browser run.

/** Appended after the SDK stand-in: counts the calls the app makes into vibe.auth / vibe.db / vibe.storage. Self-contained. */
export const COUNTER_SCRIPT = `\n;(function (w) {
  var c = w.__vbCalls = { auth: 0, db: 0, storage: 0 };
  var v = w.vibe; if (!v) return;
  ['signIn', 'user', 'signOut', 'onChange'].forEach(function (k) { var f = v.auth && v.auth[k]; if (typeof f === 'function') v.auth[k] = function () { c.auth++; return f.apply(this, arguments); }; });
  if (v.db && typeof v.db.from === 'function') { var from = v.db.from; v.db.from = function () { c.db++; return from.apply(this, arguments); }; }
  ['upload', 'list', 'url', 'remove'].forEach(function (k) { var f = v.storage && v.storage[k]; if (typeof f === 'function') v.storage[k] = function () { c.storage++; return f.apply(this, arguments); }; });
})(window);\n`;

/**
 * Runs inside the page after the clicks: how much the person would see. Self-contained (serialised into the page). A page counts as
 * showing something when it has visible text, a visible control or media element (button, input, canvas, svg, img, video, iframe), or
 * any visible element that is painted: a background image or gradient, a non-transparent background colour or a border. The last
 * kind matters for apps drawn with divs and CSS alone (a lamp, a progress ring, a pixel grid) that have no text and no control.
 */
export function pageStats() {
    var vis = function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    var text = ((document.body && document.body.innerText) || '').replace(/\s+/g, '').length;
    var els = [].filter.call(document.querySelectorAll('button,input,select,textarea,a[href],canvas,svg,img,video,iframe,[onclick]'), vis).length;
    var all = document.body ? document.body.querySelectorAll('*') : [];
    for (var i = 0; i < all.length && i < 3000; i++) {
        var e = all[i];
        if (!vis(e)) continue;
        var cs = getComputedStyle(e);
        var bg = cs.backgroundColor;
        if ((cs.backgroundImage && cs.backgroundImage !== 'none') || (bg && bg !== 'transparent' && !/^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)$/.test(bg)) || (cs.borderTopStyle !== 'none' && parseFloat(cs.borderTopWidth) > 0)) els++;
    }
    return { text: text, elements: els };
}

/** How long a page that looks blank is given to draw something (a script that renders after a fetch or a timer) before it counts as blank. */
export const BLANK_SETTLE_MS = 4000;

/** Measures with `measure` (page.evaluate of pageStats); while the page looks empty, measures again every 500 ms until `settleMs` is used up. Returns the last stats. */
export async function settledStats(measure, settleMs = BLANK_SETTLE_MS, wait = (ms) => new Promise((r) => setTimeout(r, ms))) {
    let stats = await measure();
    for (let waited = 0; stats && stats.text === 0 && stats.elements === 0 && waited < settleMs; waited += 500) {
        await wait(500);
        stats = await measure();
    }
    return stats;
}

/**
 * @param {{ loaded?: boolean, aborted?: 'timeout'|'harness', stats?: {text:number, elements:number}, calls?: {auth:number, db:number, storage:number}, errors?: number } | undefined} raw what the browser run saw (undefined: no browser)
 * @param {{ needsBackend?: boolean }} opts
 * @returns {{ status: 'ok'|'warn'|'skipped', codes: string[] }} codes are fixed words: blank, runtime_error, backend_untouched, no_browser, timeout, harness
 */
export function summarizeSmoke(raw, { needsBackend = false } = {}) {
    if (!raw || !raw.loaded) return { status: 'skipped', codes: ['no_browser'] };
    // The run did not finish (a click that never returned, the browser died): nothing was proven, so it is not "ok".
    if (raw.aborted && !raw.errors) return { status: 'skipped', codes: [raw.aborted] };
    const codes = [];
    if (raw.errors) codes.push('runtime_error');
    if (raw.stats && raw.stats.text === 0 && raw.stats.elements === 0) codes.push('blank');
    if (needsBackend && raw.calls && raw.calls.auth + raw.calls.db === 0) codes.push('backend_untouched');
    return { status: codes.length ? 'warn' : 'ok', codes };
}

/**
 * Whether a blank page FAILS the build (goes to the fix pass) or is only reported in the smoke result. On by default. Off with
 * SMOKE_BLANK_CHECK=off, and also with CAPABILITY_PLAN=off (the documented way back to the previous behaviour, which had no blank check).
 */
export const blankFailsBuild = (env = process.env) => env.SMOKE_BLANK_CHECK !== 'off' && env.CAPABILITY_PLAN !== 'off';

/** The one-line problem the fix pass sees for a blank page. */
export const BLANK_PROBLEM = 'the page is blank after it loads: no visible text, controls or drawing. Render the main screen immediately on load';
