// Pre-publish scan of a generated app's front-end files. A best-effort check for obvious hardcoded secrets and obvious requests the proxy
// cannot vouch for; it is not a security boundary (a page can reach outside hosts in many ways this does not look for).
// Findings never include the secret value, only its kind, file and line.
//
// Run time is linear in the size of the input: every pattern is anchored on a literal, has a fixed or bounded repeat count, and nothing is
// re-sliced per finding. The text may come from a stranger (an uploaded site), so one request must not be able to hold a process.
import { isPrivateAddress } from './ssrf.js';

export const MAX_FINDINGS = 50; // per call; the rest is not reported

// "{n,}" and "{n}" accept the same texts when a pattern only has to say yes or no, and "{n}" cannot backtrack over a long run.
const SECRET_PATTERNS = [
    /AIza[0-9A-Za-z_-]{30}/, /\bsk-[A-Za-z0-9_-]{20}/, /\bgh[pousr]_[A-Za-z0-9]{30}/, /\bgithub_pat_[A-Za-z0-9_]{30}/,
    /\bAKIA[0-9A-Z]{16}\b/, /\b[sr]k_live_[A-Za-z0-9]{16}/, /\bxox[baprs]-[A-Za-z0-9-]{10}/, /\bAQ\.[A-Za-z0-9_-]{30}/,
    /\bsb_secret_[A-Za-z0-9_-]{16}/,
];
const KEYWORD = /api[_-]?key|secret|token|passwd|password|auth/gi;
// After the key-like word (and the rest of the identifier it sits in): an optional quote, then ':' or '=', then a long quoted literal.
const KEYWORD_TAIL = /["']?\s{0,20}[:=]\s{0,20}(["'`])([A-Za-z0-9_\-+/=.]{24,})\1/y;
const WORD_RUN = /\w+/y;
const SEGMENT = /[A-Za-z0-9_-]+/g;
const REQUEST_CALLS = [/\bfetch\s{0,200}\(\s{0,200}/g, /\bnew\s{1,50}(?:WebSocket|EventSource)\s{0,200}\(\s{0,200}/g, /\.open\s{0,200}\(\s{0,200}["'`][A-Za-z]{1,20}["'`]\s{0,200},\s{0,200}/g];
const LITERAL = /(["'`])((?:(?!\1)[^\\\n]|\\.){0,2000})\1/y;
const SCRIPT_OPEN = /<script\b/gi;
const SCRIPT_SRC = /\ssrc\s{0,50}=\s{0,50}["']?((?:https?:)?\/\/([^"'\s>/]+)[^"'\s>]*)/i;
const MAX_TAG = 4000;

/** Line numbers by binary search over the line starts; built once per file. */
function lineIndex(text) {
    const starts = [0];
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    return (pos) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; } return lo + 1; };
}

// A JWT: three dot-separated runs; the first holds a word-boundary "eyJ" with 10+ characters after it, the second starts with "eyJ" and has 10+ more, the third has 10+.
function jwtIndex(text) {
    SEGMENT.lastIndex = 0;
    let a = SEGMENT.exec(text), b = null, c = null;
    while (a) {
        b = null; c = null;
        const end = a.index + a[0].length;
        if (text.charCodeAt(end) === 46) { SEGMENT.lastIndex = end + 1; const m = SEGMENT.exec(text); if (m && m.index === end + 1) b = m; }
        if (b) {
            const end2 = b.index + b[0].length;
            if (text.charCodeAt(end2) === 46) { SEGMENT.lastIndex = end2 + 1; const m = SEGMENT.exec(text); if (m && m.index === end2 + 1) c = m; }
        }
        if (b && c && b[0].startsWith('eyJ') && b[0].length >= 13 && c[0].length >= 10) {
            const s = a[0];
            for (let p = s.indexOf('eyJ'); p !== -1; p = s.indexOf('eyJ', p + 1)) {
                if ((p === 0 || s[p - 1] === '-') && s.length - p - 3 >= 10) return a.index + p;
            }
        }
        SEGMENT.lastIndex = b ? b.index : end;   // go on from the next run (the second one may start a token of its own)
        a = SEGMENT.exec(text);
    }
    return -1;
}

function secretIndexes(text) {
    const out = [];
    for (const p of SECRET_PATTERNS) { const m = p.exec(text); if (m) out.push(m.index); }
    const j = jwtIndex(text); if (j !== -1) out.push(j);
    KEYWORD.lastIndex = 0;
    // The identifier a keyword sits in ends where its run of word characters ends; every keyword inside one run has the same tail, so the
    // run is measured once and the tail tested once (this is what keeps "tokentokentoken..." linear).
    let runEnd = -1, tested = -1;
    for (let m = KEYWORD.exec(text); m; m = KEYWORD.exec(text)) {
        const e = m.index + m[0].length;
        if (e >= runEnd) { WORD_RUN.lastIndex = e; runEnd = WORD_RUN.test(text) ? WORD_RUN.lastIndex : e; }
        if (runEnd === tested) continue;
        tested = runEnd;
        KEYWORD_TAIL.lastIndex = runEnd;
        if (KEYWORD_TAIL.test(text)) { out.push(m.index); break; }
    }
    return out;
}

function classify(url, allowedHosts) {
    if (/^\/(?!\/)/.test(url) || (!/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith('//'))) return null; // relative
    let u;
    try { u = new URL(url.startsWith('//') ? 'https:' + url : url.replace(/^(wss?):/i, 'https:')); } catch { return 'unverifiable_request'; }
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || ((/^[\d.]+$/.test(host) || host.includes(':')) && isPrivateAddress(host))) return 'private_request';
    return allowedHosts.includes(host) ? null : 'external_request';
}

/** Secrets only, for files that are not code (json, txt, md, xml ...). Same result shape as scanFrontEnd. */
export function scanSecretsOnly(files) {
    const problems = [];
    for (const [file, text] of Object.entries(files)) {
        if (problems.length >= MAX_FINDINGS) break;
        if (typeof text !== 'string' || !text) continue;
        const lineAt = lineIndex(text);
        const seen = new Set();
        for (const i of secretIndexes(text)) {
            const line = lineAt(i);
            if (seen.has(line)) continue;
            seen.add(line);
            problems.push({ kind: 'hardcoded_secret', file, line, detail: 'a credential-shaped value is written into the file' });
            if (problems.length >= MAX_FINDINGS) break;
        }
    }
    return { ok: problems.length === 0, problems };
}

export function scanFrontEnd(files, { allowedHosts = [] } = {}) {
    const problems = [];
    for (const [file, text] of Object.entries(files)) {
        if (problems.length >= MAX_FINDINGS) break;
        if (!/\.(html?|js|mjs)$/i.test(file) || typeof text !== 'string') continue;
        const lineAt = lineIndex(text);
        const add = (kind, i, detail) => { if (problems.length < MAX_FINDINGS) problems.push({ kind, file, line: lineAt(i), detail }); };
        const seenSecretLines = new Set();
        for (const i of secretIndexes(text)) {
            const line = lineAt(i);
            if (seenSecretLines.has(line)) continue; // one finding per line, whichever pattern saw it
            seenSecretLines.add(line);
            add('hardcoded_secret', i, 'a credential-shaped value is written into the page');
        }
        for (const re of REQUEST_CALLS) {
            re.lastIndex = 0;
            for (let m = re.exec(text); m && problems.length < MAX_FINDINGS; m = re.exec(text)) {
                LITERAL.lastIndex = m.index + m[0].length;
                const lit = LITERAL.exec(text);
                if (!lit) { add('unverifiable_request', m.index, 'request target is not a string literal'); continue; }
                const url = lit[2];
                if (url.startsWith('${')) { add('unverifiable_request', m.index, 'request target is built at run time'); continue; }
                const kind = classify(url.split('${')[0], allowedHosts);
                if (kind) add(kind, m.index, `request to ${url.slice(0, 60).replace(/[?#].*/, '')}`);
            }
        }
        // Script tags: each tag is read up to its ">", to the next "<script", or MAX_TAG characters, so the text between tags is read once.
        SCRIPT_OPEN.lastIndex = 0;
        let gt = -2;
        for (let m = SCRIPT_OPEN.exec(text); m && problems.length < MAX_FINDINGS; ) {
            const start = m.index;
            const next = SCRIPT_OPEN.exec(text);
            if (gt !== -1 && gt < start) gt = text.indexOf('>', start);
            let end = Math.min(start + MAX_TAG, next ? next.index : text.length);
            if (gt !== -1 && gt < end) end = gt;
            const hit = SCRIPT_SRC.exec(text.slice(start, end));
            if (hit && !allowedHosts.includes(hit[2].toLowerCase())) add('external_script', start, `script loaded from ${hit[2]}`);
            m = next;
        }
    }
    return { ok: problems.length === 0, problems };
}
