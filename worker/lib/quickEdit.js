// Quick edit (point-and-click editing without AI, owner yes 2026-12-29): an element picked in the preview gets new text, a text colour,
// a background colour or a text size written straight into the app's HTML. No model is called, so it is instant and free.
//
// Only an element whose text sits directly in the page's HTML can be changed this way: <tag ...>its text</tag> with no other tags
// inside, found exactly once across the app's .html files. Anything else (text a script draws, nested markup, the same text twice)
// answers not_editable and the client offers the usual AI change instead. Nothing here guesses.

const TAG = /^[a-z][a-z0-9-]{0,19}$/;
// never edited: page structure, raw-text elements and form controls whose text is not shown as written
const SKIP_TAGS = new Set(['html', 'head', 'body', 'title', 'meta', 'link', 'script', 'style', 'noscript', 'template', 'textarea', 'select', 'option', 'iframe', 'svg', 'math']);
const HEX = /^#[0-9a-f]{6}$/i;
export const QUICK_LIMITS = Object.freeze({ maxText: 300, maxPicked: 199, minSize: 8, maxSize: 96, maxFiles: 50, maxFileBytes: 1_000_000 });

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8}|#39);/gi, (m, e) => {
        const k = e.toLowerCase();
        if (k in NAMED) return NAMED[k];
        if (k.startsWith('#x')) { const n = parseInt(k.slice(2), 16); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
        if (k.startsWith('#')) { const n = parseInt(k.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
        return m;
    });
}
const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const norm = (s) => String(s).replace(/[\s\u00a0]+/g, ' ').trim();

/** The requested changes, checked; null when nothing valid was asked. */
export function readSet(set) {
    if (!set || typeof set !== 'object') return null;
    const out = {};
    if (set.text !== undefined) {
        if (typeof set.text !== 'string') return null;
        const t = norm(set.text).slice(0, QUICK_LIMITS.maxText);
        if (!t) return null;
        out.text = t;
    }
    for (const k of ['color', 'background']) {
        if (set[k] === undefined) continue;
        if (typeof set[k] !== 'string' || !HEX.test(set[k])) return null;
        out[k] = set[k].toLowerCase();
    }
    if (set.fontSize !== undefined) {
        const n = Number(set.fontSize);
        if (!Number.isInteger(n) || n < QUICK_LIMITS.minSize || n > QUICK_LIMITS.maxSize) return null;
        out.fontSize = n;
    }
    return Object.keys(out).length ? out : null;
}

/** The start tag's attributes with style properties set (later declarations win, so the new ones go last). */
export function withStyle(attrs, props) {
    const a = attrs || '';
    const m = /\sstyle\s*=\s*("([^"]*)"|'([^']*)')/i.exec(a);
    const decls = (m ? (m[2] ?? m[3] ?? '') : '').split(';').map((d) => d.trim()).filter(Boolean)
        .filter((d) => !Object.keys(props).includes(d.split(':')[0].trim().toLowerCase()));
    for (const [k, v] of Object.entries(props)) decls.push(`${k}: ${v}`);
    const style = ` style="${decls.join('; ').replace(/"/g, "'")}"`;
    return m ? a.slice(0, m.index) + style + a.slice(m.index + m[0].length) : a + style;
}

// Script, style, template and textarea bodies and comments are blanked out (same length) before searching, so markup written inside a
// script ("<p>From script</p>" in a string) is never taken for the page's own HTML.
const OPAQUE = /<!--[\s\S]*?(?:-->|$)|<(script|style|template|textarea|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
export const masked = (html) => html.replace(OPAQUE, (m) => ' '.repeat(m.length));

function candidates(files, tag) {
    const re = new RegExp(`<${tag}(\\s[^<>]*)?>([^<]*)</${tag}\\s*>`, 'gi');
    const out = [];
    for (const [file, html] of Object.entries(files)) {
        const plain = masked(html);
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(plain))) out.push({ file, index: m.index, length: m[0].length, attrs: m[1] || '', inner: m[2] });
    }
    return out;
}

/**
 * files: { path: html } (the app's .html files). element: { tag, text } as picked. set: { text?, color?, background?, fontSize? }.
 * Returns { ok: true, file, html, summary } or { ok: false, code: 'bad_request' | 'not_editable' }.
 */
export function applyQuickEdit(files, element, rawSet) {
    const tag = String(element?.tag || '').toLowerCase();
    const picked = norm(element?.text || '');
    const set = readSet(rawSet);
    if (!TAG.test(tag) || !set) return { ok: false, code: 'bad_request' };
    if (SKIP_TAGS.has(tag) || !picked || picked.length > QUICK_LIMITS.maxPicked) return { ok: false, code: 'not_editable' };
    const all = candidates(files, tag);
    let hits = all.filter((c) => norm(decodeEntities(c.inner)) === picked);
    // innerText follows CSS text-transform, so "SIGN UP" on screen can be "Sign up" in the file
    if (!hits.length) hits = all.filter((c) => norm(decodeEntities(c.inner)).toLowerCase() === picked.toLowerCase());
    if (hits.length !== 1) return { ok: false, code: 'not_editable' };
    const hit = hits[0];
    const props = {};
    if (set.color) props.color = set.color;
    if (set.background) props['background-color'] = set.background;
    if (set.fontSize) props['font-size'] = `${set.fontSize}px`;
    const attrs = Object.keys(props).length ? withStyle(hit.attrs, props) : hit.attrs;
    let inner = hit.inner;
    if (set.text) {
        const lead = /^\s*/.exec(inner)[0]; const trail = /\s*$/.exec(inner)[0];
        inner = lead + escText(set.text) + trail;
    }
    const html = files[hit.file];
    const next = html.slice(0, hit.index) + `<${tag}${attrs}>${inner}</${tag}>` + html.slice(hit.index + hit.length);
    const what = [set.text && 'text', set.color && 'colour', set.background && 'background', set.fontSize && 'size'].filter(Boolean).join(', ');
    return { ok: true, file: hit.file, html: next, summary: `<${tag}> "${picked.slice(0, 60)}": ${what}` };
}
