// Search-and-replace edits: the model quotes the exact text to change and what to put there, instead of sending whole files
// back. A small fix stays small, nothing else in the app can be rewritten along the way, and the reply is a fraction of the
// size. An edit is applied only when what it quotes is in the file exactly once; one that is not refuses the whole set. When the exact text is
// nowhere, the same lines with other spacing at their ends are accepted, again only when there is exactly one such place.

export const EDIT_FORMAT = `

## OUTPUT FORMAT (overrides any instruction about using tools or returning files)
You cannot run tools. Change the files only with edit blocks, in this exact form, one block per place:
<edit path="index.html">
<find>
text copied exactly from the current file
</find>
<replace>
what goes there instead
</replace>
</edit>
The text in <find> must be copied character for character from the current file, including indentation, and must occur in it exactly once: keep it as short as it can be while still occurring once. Do not reformat, shorten or rewrite anything you are not fixing. To add code, find the line next to it and repeat that line in <replace>. No text outside the edit blocks.`;

// Each <edit path="..."> runs to its </edit>, or to the next <edit> or <file> block, or to the end of the reply. Inside it, one or more
// <find>...</find><replace>...</replace> pairs (29 Dec 2026: 80 of 1,360 changes in 7 days fell back to rewriting every file because a
// reply could not be read; replies with several pairs in one block, or without a closing </replace>, were refused whole). A pair may
// close its <replace> with </replace>, or end where the next <find> or the block ends; <replace/> is an empty replacement.
// Tags may carry other attributes or spacing (<edit path="a" >, <find >), and a <find> closed by mistake with </replace> right before its
// <replace> is read as closed (both seen in replies refused as unreadable on 29 Dec 2026).
const OPENER = /<edit\b([^>]*)>/g;
const PATH_ATTR = /\bpath\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))/;
const FIND_OPEN = /<find\b[^>]*>/g;
const PAIR = /<find\b[^>]*>\r?\n?([\s\S]*?)\r?\n?(?:<\/find>|<\/replace>(?=\s*<replace\b))\s*(?:<replace\b[^>/]*>\r?\n?([\s\S]*?)\r?\n?(?:<\/replace>|(?=\s*<find\b)|\s*$)|<replace\s*\/>)/g;

/** [{ path, find, replace }] from a reply, or null when there is an edit block that cannot be read. */
export function parseEdits(reply) {
    const text = String(reply || '');
    const opens = [...text.matchAll(OPENER)];
    const edits = [];
    for (const [i, m] of opens.entries()) {
        const attr = PATH_ATTR.exec(m[1]);
        if (!attr) return null; // an edit block that names no file
        const from = m.index + m[0].length;
        let chunk = text.slice(from, i + 1 < opens.length ? opens[i + 1].index : text.length);
        const file = chunk.search(/<file\s/);
        if (file >= 0) chunk = chunk.slice(0, file);
        const close = chunk.indexOf('</edit>');
        if (close >= 0) chunk = chunk.slice(0, close);
        const pairs = [...chunk.matchAll(PAIR)];
        if (!pairs.length || pairs.length !== (chunk.match(FIND_OPEN) || []).length) return null; // a <find> without its pair
        const path = (attr[1] ?? attr[2] ?? attr[3]).trim().replace(/^\.?\//, '');
        for (const q of pairs) edits.push({ path, find: q[1], replace: q[2] ?? '' });
    }
    return edits;
}

const MAX_EDITS = 20;
const occurrences = (text, part) => { let n = 0; for (let at = text.indexOf(part); at !== -1 && n < 2; at = text.indexOf(part, at + 1)) n += 1; return n; };

const indentOf = (l) => /^[ \t]*/.exec(l)[0];

/** The only place where the quoted lines are in `text` when spacing at the ends of lines is ignored: { at, length, replace }, 0 (nowhere) or 2 (several). */
function looseMatch(text, find, replace) {
    const bare = find.trim();
    const n = occurrences(text, bare);
    if (n > 1) return 2;
    if (n === 1) return { at: text.indexOf(bare), length: bare.length, replace: replace.trim() };
    const want = bare.split('\n').map((l) => l.trim());
    if (want.length < 2) return 0;
    const lines = text.split('\n');
    const trimmed = lines.map((l) => l.trim());
    const hits = [];
    for (let i = 0; i + want.length <= lines.length && hits.length < 2; i++) if (want.every((w, k) => trimmed[i + k] === w)) hits.push(i);
    if (hits.length !== 1) return hits.length ? 2 : 0;
    const block = lines.slice(hits[0], hits[0] + want.length).join('\n');
    // new lines get the file's indentation where the quote had another one
    const quoted = indentOf(find.split('\n').find((l) => l.trim()));
    const real = indentOf(lines[hits[0]]);
    const body = replace.replace(/^(?:[ \t]*\n)+|\s+$/g, '');
    const put = body.split('\n').map((l) => (l.trim() && l.startsWith(quoted) ? real + l.slice(quoted.length) : l)).join('\n');
    return { at: lines.slice(0, hits[0]).reduce((a, l) => a + l.length + 1, 0), length: block.length, replace: put };
}

/** The file an edit means: the named one, or the only one with that file name when the folder was left out or wrong. */
function fileFor(files, path) {
    if (Object.hasOwn(files, path)) return path;
    const base = (p) => p.split('/').pop();
    const same = Object.keys(files).filter((p) => base(p) === base(path));
    return same.length === 1 ? same[0] : null;
}

/**
 * The files with the edits made, in order, or why not: { ok, files, problem }. A fix may not take most of a file with it:
 * what is replaced is bounded, and no file may come out much shorter than it went in. loose: how many needed the second way of matching.
 */
export function applyEdits(files, edits, { maxReplacedShare = 0.35, minKeptShare = 0.85, allowance = 2000 } = {}) {
    if (!edits?.length) return { ok: false, problem: 'no edits' };
    if (edits.length > MAX_EDITS) return { ok: false, problem: 'too many edits' };
    const out = { ...files };
    const replaced = {};
    let loose = 0;
    for (const asked of edits) {
        const path = fileFor(files, asked.path);
        if (!path) return { ok: false, problem: `no such file: ${asked.path}`.slice(0, 100) };
        if (path !== asked.path) loose += 1;
        const e = { ...asked, path };
        if (!e.find.trim()) return { ok: false, problem: 'nothing quoted' };
        const crlf = out[e.path].includes('\r\n');
        const current = crlf ? out[e.path].replace(/\r\n/g, '\n') : out[e.path];
        const find = e.find.replace(/\r\n/g, '\n');
        const n = occurrences(current, find);
        if (n > 1) return { ok: false, problem: 'quoted text occurs more than once' };
        const replace = e.replace.replace(/\r\n/g, '\n');
        const hit = n === 1 ? { at: current.indexOf(find), length: find.length, replace } : looseMatch(current, find, replace);
        if (typeof hit === 'number') return { ok: false, problem: hit ? 'quoted text occurs more than once' : 'quoted text is not in the file' };
        if (n !== 1) loose += 1;
        const next = current.slice(0, hit.at) + hit.replace + current.slice(hit.at + hit.length);
        out[e.path] = crlf ? next.replace(/\n/g, '\r\n') : next;
        replaced[e.path] = (replaced[e.path] || 0) + hit.length;
    }
    for (const [p, size] of Object.entries(replaced)) {
        if (size > Math.max(allowance, files[p].length * maxReplacedShare)) return { ok: false, problem: 'the edits replace too much of the file' };
        if (out[p].length < files[p].length * minKeptShare - allowance / 4) return { ok: false, problem: 'the file would come out much shorter' };
    }
    return { ok: true, files: out, ...(loose && { loose }) };
}

/**
 * Like applyEdits, but the edits that can be applied are, and the ones that cannot are listed: { files, applied, failed: [{ path, find,
 * problem }] }. Only a quote that is not in the file, or is in it more than once, is skipped this way; any other problem (no such file,
 * too many edits, too much replaced) gives null, as the whole set is then better sent again. Used to ask the model again for only the
 * blocks that missed (lib/generate.js editRepairs) instead of every changed file in full.
 */
export function applySomeEdits(files, edits, opts = {}) {
    if (!edits?.length || edits.length > MAX_EDITS) return null;
    let current = { ...files };
    const failed = [];
    let applied = 0;
    for (const e of edits) {
        const one = applyEdits(current, [e], { ...opts, maxReplacedShare: 1, minKeptShare: 0, allowance: Infinity });
        if (one.ok) { current = one.files; applied += 1; continue; }
        if (!/not in the file|more than once/.test(one.problem)) return null;
        failed.push({ path: e.path, find: e.find, problem: one.problem });
    }
    if (!applied) return { files, applied, failed };
    // the bounds of the whole set still hold for what was applied
    const check = applyEdits(files, edits.filter((e) => !failed.some((f) => f.path === e.path && f.find === e.find)), opts);
    if (!check.ok) return null;
    return { files: check.files, applied, failed };
}

/** A fixed code for why edits did not apply, for the outcome log (the problem itself may name a file). */
export function editProblemCode(problem) {
    const p = String(problem || '');
    return /not in the file/.test(p) ? 'not_found' : /more than once/.test(p) ? 'ambiguous' : /could not be read/.test(p) ? 'unreadable' : /no such file/.test(p) ? 'no_file' : /too many edits/.test(p) ? 'too_many' : /too much|much shorter/.test(p) ? 'too_big' : 'other';
}
