// Search-and-replace edits: the model quotes the exact text to change and what to put there, instead of sending whole files
// back. A small fix stays small, nothing else in the app can be rewritten along the way, and the reply is a fraction of the
// size. An edit is applied only when what it quotes is in the file exactly once; one that is not refuses the whole set.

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

const BLOCK = /<edit\s+path="([^"]+)"\s*>\s*<find>\r?\n?([\s\S]*?)\r?\n?<\/find>\s*<replace>\r?\n?([\s\S]*?)\r?\n?<\/replace>\s*<\/edit>/g;

/** [{ path, find, replace }] from a reply, or null when there is an edit block that cannot be read. */
export function parseEdits(reply) {
    const text = String(reply || '');
    const edits = [...text.matchAll(BLOCK)].map((m) => ({ path: m[1].trim().replace(/^\.\//, ''), find: m[2], replace: m[3] }));
    return edits.length === (text.match(/<edit\s+path=/g) || []).length ? edits : null;
}

const MAX_EDITS = 20;
const occurrences = (text, part) => { let n = 0; for (let at = text.indexOf(part); at !== -1 && n < 2; at = text.indexOf(part, at + 1)) n += 1; return n; };

/**
 * The files with the edits made, in order, or why not: { ok, files, problem }. A fix may not take most of a file with it:
 * what is replaced is bounded, and no file may come out much shorter than it went in.
 */
export function applyEdits(files, edits, { maxReplacedShare = 0.35, minKeptShare = 0.85, allowance = 2000 } = {}) {
    if (!edits?.length) return { ok: false, problem: 'no edits' };
    if (edits.length > MAX_EDITS) return { ok: false, problem: 'too many edits' };
    const out = { ...files };
    const replaced = {};
    for (const e of edits) {
        if (!Object.hasOwn(files, e.path)) return { ok: false, problem: `no such file: ${e.path}`.slice(0, 100) };
        if (!e.find.trim()) return { ok: false, problem: 'nothing quoted' };
        const crlf = out[e.path].includes('\r\n');
        const current = crlf ? out[e.path].replace(/\r\n/g, '\n') : out[e.path];
        const find = e.find.replace(/\r\n/g, '\n');
        const n = occurrences(current, find);
        if (n !== 1) return { ok: false, problem: n ? 'quoted text occurs more than once' : 'quoted text is not in the file' };
        const at = current.indexOf(find);
        const next = current.slice(0, at) + e.replace.replace(/\r\n/g, '\n') + current.slice(at + find.length);
        out[e.path] = crlf ? next.replace(/\n/g, '\r\n') : next;
        replaced[e.path] = (replaced[e.path] || 0) + find.length;
    }
    for (const [p, size] of Object.entries(replaced)) {
        if (size > Math.max(allowance, files[p].length * maxReplacedShare)) return { ok: false, problem: 'the edits replace too much of the file' };
        if (out[p].length < files[p].length * minKeptShare - allowance / 4) return { ok: false, problem: 'the file would come out much shorter' };
    }
    return { ok: true, files: out };
}
