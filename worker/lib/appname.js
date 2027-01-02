// The launcher label and package id of an exported APK. The label is the app's own title (the backend sends the page's <title>, or the
// project title): it is cleaned and cut here, never re-cased or stripped of "English verbs" (that heuristic turned every non-English
// name into the start of the prompt, cut mid-word, and broke Turkish dotted/dotless i).
import crypto from 'node:crypto';

const MAX_LABEL = 30;
const BAD_CHARS = /[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩‎‏؜﻿]/g; // control, bidi override/isolate marks, BOM; ZWNJ/ZWJ kept for Persian and Indic scripts
const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const segmenter = (granularity) => (typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity }) : null);
const graphemes = (s) => { const g = segmenter('grapheme'); return g ? [...g.segment(s)].map((x) => x.segment) : Array.from(s); };

// Same algorithm as cutAtWord in backend/lib/projectTitle.js (a test keeps them identical; the two services deploy separately).
function cutAtWord(text, max) {
    const s = String(text ?? '').trim();
    const gs = graphemes(s);
    if (gs.length <= max) return s;
    const w = SPACELESS.test(s) ? segmenter('word') : null;
    if (w) {
        let out = '';
        let n = 0;
        for (const x of w.segment(s)) {
            const k = graphemes(x.segment).length;
            if (n + k > max) break;
            out += x.segment;
            n += k;
        }
        if (out.trim()) return out.trim();
    }
    const cut = gs.slice(0, max).join('');
    const space = cut.search(/\s\S*$/);
    if (/\S/.test(gs[max] ?? '') && space > 0) return cut.slice(0, space).trim();
    return cut.trim();
}

/** The launcher label: cleaned, at most 30 graphemes, cut at a word boundary; 'My App' when nothing usable is left. */
export function appLabel(raw) {
    const clean = String(raw ?? '').replace(BAD_CHARS, '').replace(/\s+/g, ' ').trim().normalize('NFC');
    return cutAtWord(clean, MAX_LABEL) || 'My App';
}

/** Text safe inside <string> in res/values/strings.xml: XML entities, Android escapes, no % or backslash (format and escape characters). */
export function androidXmlText(text) {
    return String(text ?? '')
        .replace(/[%\\]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/(["'])/g, '\\$1')
        .replace(/^([@?])/, '\\$1');
}

/** strings.xml with the app_name set. A function replacer: a label containing "$&" or "$1" must not be read as a replacement pattern. */
export function applyAppName(stringsXml, label) {
    const safe = androidXmlText(appLabel(label));
    return stringsXml.replace(/(<string name="app_name">)[^<]*(<\/string>)/, (_m, a, b) => `${a}${safe}${b}`);
}

/**
 * com.vibebuild.app.a<up to 20 lowercase letters or digits>: the same value as before for every project id (UUIDs in practice), so an
 * updated APK stays the same app. An id with no ASCII letter or digit at all (missing, empty, only Arabic or Devanagari characters)
 * used to give the shared package "aapp" for every such project; it now gets its own random one.
 */
export function packageIdFor(projectId) {
    let tail = String(projectId ?? '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    if (!tail) tail = crypto.randomBytes(10).toString('hex');
    return `com.vibebuild.app.a${tail.slice(0, 20)}`;
}
