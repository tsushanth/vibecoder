// The tools of the change loop (lib/toolloop.js). They work on an in-memory copy of the project: nothing here touches the disk, a
// shell, the network or anything outside the project's own text files, so a path can only ever name a file already in that copy.
// Every argument is checked before it is used, files that are hidden (dot files and folders, key and credential files) are
// neither listed, read, searched nor changed, and what a tool returns is bounded.
import crypto from 'node:crypto';
import { applyEdits } from './edits.js';
import { forCheck } from './autofix.js';
import { hasGitSegment } from './gitSafe.js';
import { isHiddenPath } from './hiddenPath.js';

export const TOOL_LIMITS = {
    listFiles: 150, // paths shown by list_files
    readLines: 250, // lines one read_file call returns
    readChars: 12_000, // characters one read_file call returns
    lineChars: 1_200, // a longer line is shown cut (search shows the part around the match)
    searchHits: 30,
    snippetChars: 160,
    queryMin: 2,
    queryMax: 120,
    findMax: 6_000,
    replaceMax: 24_000,
    createMax: 60_000,
    createFiles: 5,
    projectFiles: 400,
    resultChars: 6_000, // anything a tool returns is cut to this
    problemChars: 240,
    problemsShown: 8,
};

const TEXT_EXT = /\.(html|css|js|mjs|json|svg|txt|md|webmanifest)$/i; // same files readProject (lib/files.js) reads
const SKIP_NAMES = new Set(['CLAUDE.md', 'vibedata.js', 'vibe.js', 'screenshot.png', '.git', '.claude', 'node_modules']);
const NEW_PATH = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*){0,3}$/;

/** The tools, with the arguments each takes. `int` arguments are whole numbers; `path` is checked by pathProblem. */
const SPEC = {
    list_files: {},
    read_file: { path: 'path', start: 'int?', end: 'int?' },
    search: { query: 'text', path: 'path?' },
    run_checks: {},
    read_console: {},
    finish: {},
};
export const TOOL_NAMES = [...Object.keys(SPEC), 'edit', 'create_file'];

/** A path as the model wrote it, made plain; null when it cannot name a project file. */
export function cleanPath(p) {
    if (typeof p !== 'string' || !p || p.length > 200 || /[\u0000-\u001f\u007f\\]/.test(p)) return null;
    const rel = p.replace(/^\.\//, '');
    if (!rel || rel.startsWith('/') || rel.endsWith('/') || rel.split('/').some((s) => s === '' || s === '.' || s === '..')) return null;
    if (/%[0-9a-f]{2}/i.test(rel)) return null; // an encoded dot or slash is never a project file
    return rel;
}

/** Why a path may not be used, or null. Used for every path the model gives, before anything is looked up. */
export function pathProblem(p) {
    const rel = cleanPath(p);
    if (!rel) return 'not a valid project path (use a relative path such as index.html or js/app.js)';
    if (isHiddenPath(rel) || hasGitSegment(rel)) return 'that file is not available';
    if (SKIP_NAMES.has(rel.split('/').pop())) return 'that file is not available';
    return null;
}

const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const lineCount = (s) => (s === '' ? 0 : s.split('\n').length);
const signature = (files) => { const h = crypto.createHash('sha1'); for (const k of Object.keys(files).sort()) { h.update(k); h.update('\0'); h.update(files[k]); h.update('\0'); } return h.digest('hex'); };

/** { ok, value } or { ok:false, error }: the arguments of one tool call checked against its specification. */
function validate(name, args) {
    const spec = SPEC[name];
    if (!spec) return { ok: false, error: `unknown tool "${String(name).slice(0, 30)}"` };
    if (args === undefined || args === null) args = {};
    if (typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: 'the arguments must be a JSON object' };
    const extra = Object.keys(args).filter((k) => !Object.hasOwn(spec, k));
    if (extra.length) return { ok: false, error: `unknown argument "${extra[0].slice(0, 30)}"` };
    const value = {};
    for (const [key, kind] of Object.entries(spec)) {
        const optional = kind.endsWith('?');
        const type = kind.replace('?', '');
        const v = args[key];
        if (v === undefined || v === null) { if (optional) continue; return { ok: false, error: `missing argument "${key}"` }; }
        if (type === 'int') {
            if (!Number.isInteger(v) || v < 1 || v > 10_000_000) return { ok: false, error: `"${key}" must be a whole number from 1` };
        } else if (typeof v !== 'string') {
            return { ok: false, error: `"${key}" must be text` };
        } else if (type === 'path') {
            const why = pathProblem(v);
            if (why) return { ok: false, error: `"${key}": ${why}` };
        } else if (type === 'text' && (v.length < TOOL_LIMITS.queryMin || v.length > TOOL_LIMITS.queryMax)) {
            return { ok: false, error: `"${key}" must be ${TOOL_LIMITS.queryMin} to ${TOOL_LIMITS.queryMax} characters` };
        }
        value[key] = type === 'path' ? cleanPath(v) : v;
    }
    return { ok: true, value };
}

// A reply holds tool blocks. JSON for the small ones; an edit or a new file uses the plain blocks the models already write well, so
// that code never has to be escaped inside JSON.
const BLOCK = /<invoke\s+name="([A-Za-z_]+)"\s*>([\s\S]*?)<\/invoke>|<tool\s+name="([A-Za-z_]+)"\s*>([\s\S]*?)<\/tool>|<edit\s+path="([^"]+)"\s*>\s*<find>\r?\n?([\s\S]*?)\r?\n?<\/find>\s*<replace>\r?\n?([\s\S]*?)\r?\n?<\/replace>(?:\s*<\/edit>)?|<create\s+path="([^"]+)"\s*>\r?\n?([\s\S]*?)\r?\n?<\/create>/g;
const OPENERS = /<invoke\s+name=|<tool\s+name=|<edit\s+path=|<create\s+path=/g;
const PARAM = /<parameter\s+name="([A-Za-z_]+)"\s*>([\s\S]*?)<\/parameter>/g;

/**
 * { calls: [{ name, args, problem? }], unreadable }: the calls in a reply, in order. A block that cannot be read does not cost the
 * ones that can: a tool block with arguments that are not JSON becomes a call that fails with its reason, and `unreadable` counts
 * the blocks that could not be matched at all (the loop then does not let such a reply finish the work).
 */
export function parseTurn(text) {
    const s = String(text || '');
    const calls = [];
    for (const m of s.matchAll(BLOCK)) {
        if (m[1] !== undefined) {
            // the form many models write on their own: <invoke name="read_file"><parameter name="path">index.html</parameter>...</invoke>
            const args = {};
            for (const q of m[2].matchAll(PARAM)) args[q[1]] = /^(start|end)$/.test(q[1]) && /^\s*\d+\s*$/.test(q[2]) ? Number(q[2]) : q[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
            calls.push({ name: m[1], args });
        } else if (m[3] !== undefined) {
            const body = m[4].trim();
            let args = {};
            let problem;
            if (body) {
                try { args = JSON.parse(body); } catch { problem = 'the arguments are not valid JSON'; }
            }
            calls.push({ name: m[3], args, ...(problem && { problem }) });
        } else if (m[5] !== undefined) {
            calls.push({ name: 'edit', args: { path: m[5].trim(), find: m[6], replace: m[7] } });
        } else {
            calls.push({ name: 'create_file', args: { path: m[8].trim(), content: m[9] } });
        }
    }
    return { calls, unreadable: Math.max(0, (s.match(OPENERS) || []).length - calls.length) };
}

/**
 * files: the project's text files (path -> text). check(files, { pass }) and scan(files) are the build's own gates.
 * The returned toolbox runs one tool call at a time and keeps count.
 */
export function createToolbox({ files, check, scan = null, maxChecks = 3, maxCalls = 40 }) {
    const original = { ...files };
    let working = { ...files };
    const hidden = (p) => pathProblem(p) !== null;
    const visible = () => Object.keys(working).filter((p) => !hidden(p)).sort();
    const counts = { calls: 0, list: 0, read: 0, search: 0, edit: 0, create: 0, checks: 0, console: 0, invalid: 0, refused: 0, editFailed: 0 };
    let last = null; // { sig, ok, soft, problems }
    let created = 0;

    const done = (ok, text) => ({ ok, text: short(text, TOOL_LIMITS.resultChars) });
    const bad = (text, kind = 'invalid') => { counts[kind] += 1; return done(false, text); };

    function listFiles() {
        counts.list += 1;
        const names = visible();
        const lines = names.slice(0, TOOL_LIMITS.listFiles).map((p) => `${p} (${lineCount(working[p])} lines, ${Buffer.byteLength(working[p])} bytes)`);
        if (names.length > lines.length) lines.push(`... and ${names.length - lines.length} more files (use search to find them)`);
        return done(true, lines.join('\n') || '(no files)');
    }

    function readFile({ path: p, start = 1, end }) {
        if (!Object.hasOwn(working, p)) return bad(`no such file: ${p}`, 'refused');
        counts.read += 1;
        const lines = working[p].split('\n');
        const total = working[p] === '' ? 0 : lines.length;
        const from = Math.min(start, Math.max(total, 1));
        let to = Math.min(end ?? from + TOOL_LIMITS.readLines - 1, total, from + TOOL_LIMITS.readLines - 1);
        if (to < from && total) return bad(`"end" is before "start" (the file has ${total} lines)`);
        const out = [];
        let chars = 0;
        let at = from;
        for (; at <= to; at++) {
            const raw = lines[at - 1] ?? '';
            const line = raw.length > TOOL_LIMITS.lineChars ? `${raw.slice(0, TOOL_LIMITS.lineChars)} [line cut: ${raw.length - TOOL_LIMITS.lineChars} more characters]` : raw;
            if (chars + line.length > TOOL_LIMITS.readChars && out.length) break;
            out.push(`${at}| ${line}`);
            chars += line.length + 8;
        }
        const shown = out.length ? `${from}-${from + out.length - 1}` : 'none';
        const more = from + out.length - 1 < total ? ` Ask for start=${from + out.length} to continue.` : '';
        return done(true, `${p}: lines ${shown} of ${total}.${more} (the number and bar at the start of each line are not part of the file)\n${out.join('\n')}`);
    }

    function search({ query, path: scope }) {
        counts.search += 1;
        const q = query.toLowerCase();
        const hits = [];
        let more = 0;
        for (const p of visible()) {
            if (scope && p !== scope && !p.startsWith(`${scope}/`)) continue;
            const lines = working[p].split('\n');
            for (let i = 0; i < lines.length; i++) {
                const at = lines[i].toLowerCase().indexOf(q);
                if (at === -1) continue;
                if (hits.length >= TOOL_LIMITS.searchHits) { more += 1; continue; }
                const from = Math.max(0, at - 60);
                hits.push(`${p}:${i + 1}: ${lines[i].slice(from, from + TOOL_LIMITS.snippetChars).trim()}`);
            }
        }
        if (!hits.length) return done(true, 'no matches');
        return done(true, `${hits.join('\n')}${more ? `\n... and ${more} more matches` : ''}`);
    }

    function edit({ path: p, find, replace }) {
        const why = pathProblem(p);
        if (why) return bad(`edit refused: ${why}`, 'refused');
        p = cleanPath(p);
        if (!Object.hasOwn(working, p)) return bad(`edit refused: no such file: ${p}`, 'refused');
        if (typeof find !== 'string' || typeof replace !== 'string') return bad('edit refused: the find and replace text must be text');
        if (find.length > TOOL_LIMITS.findMax || replace.length > TOOL_LIMITS.replaceMax) return bad('edit refused: the quoted text is too long; make smaller edits');
        const res = applyEdits(working, [{ path: p, find, replace }]);
        if (!res.ok) { counts.editFailed += 1; return done(false, `edit not applied: ${res.problem}. Read the lines again and copy the text exactly.`); }
        working = res.files;
        counts.edit += 1;
        return done(true, `edited ${p}`);
    }

    function createFile({ path: p, content }) {
        if (typeof p !== 'string' || !NEW_PATH.test(p) || p.length > 120 || pathProblem(p) !== null || !TEXT_EXT.test(p)) return bad('create refused: use a plain relative path ending in .html, .css, .js, .json, .svg, .txt or .md', 'refused');
        if (Object.hasOwn(working, p)) return bad(`create refused: ${p} already exists (use edit)`, 'refused');
        if (typeof content !== 'string' || content.length > TOOL_LIMITS.createMax) return bad('create refused: the content is too long', 'refused');
        if (created >= TOOL_LIMITS.createFiles || Object.keys(working).length >= TOOL_LIMITS.projectFiles) return bad('create refused: too many new files', 'refused');
        working = { ...working, [p]: content };
        created += 1;
        counts.create += 1;
        return done(true, `created ${p}`);
    }

    /** The gates as generateApp applies them: the checks, then (when those pass) the safety scan. */
    async function gate(pass = 0) {
        const c = await check(forCheck(working, original), { pass }); // as generateApp: tables the app already had are not judged
        if (!c.ok && !c.soft) return { ok: false, soft: false, problems: c.problems || ['the checks failed'] };
        const s = scan ? await scan(working) : { ok: true };
        if (!s.ok) return { ok: false, soft: false, problems: s.problems || ['the safety scan failed'] };
        return c.ok ? { ok: true, problems: [] } : { ok: false, soft: true, problems: c.problems || [] };
    }

    async function runChecks() {
        const sig = signature(working);
        if (last && last.sig === sig) return done(last.ok, `${last.ok ? 'checks passed' : `problems:\n- ${last.problems.slice(0, TOOL_LIMITS.problemsShown).map((x) => short(String(x), TOOL_LIMITS.problemChars)).join('\n- ')}`}\n(nothing changed since the last run)`);
        if (counts.checks >= maxChecks) return bad(`no more check runs are allowed for this change (${maxChecks}); finish, or fix what you can see`, 'refused');
        counts.checks += 1;
        let g;
        try { g = await gate(0); } catch (e) { last = null; return done(false, `the checks could not run: ${short(String(e?.message || e), 120)}`); }
        last = { sig, ...g };
        if (g.ok) return done(true, 'checks passed: the files are valid and the app loads and every control can be pressed without an error');
        return done(false, `problems:\n- ${g.problems.slice(0, TOOL_LIMITS.problemsShown).map((x) => short(String(x), TOOL_LIMITS.problemChars)).join('\n- ')}`);
    }

    function readConsole() {
        counts.console += 1;
        if (!last) return done(true, 'the app has not been run yet; call run_checks first');
        const lines = last.problems.filter((x) => /runtime error|screen shows|unhandled|uncaught/i.test(x));
        return done(true, lines.length ? lines.slice(0, TOOL_LIMITS.problemsShown).map((x) => `- ${short(String(x), TOOL_LIMITS.problemChars)}`).join('\n') : 'no errors from the last run');
    }

    return {
        counts,
        files: () => working,
        original: () => original,
        lastRun: () => last,
        signature: () => signature(working),
        visible,
        gate,
        /** The paths of files that differ from the start (changed or new). */
        changed: () => Object.keys(working).filter((p) => working[p] !== original[p]),
        /** Why the work as a whole cannot be delivered (a file shrunk much), or null. */
        shrunk() {
            for (const p of Object.keys(original)) {
                if (working[p] !== undefined && working[p] !== original[p] && working[p].length < original[p].length * 0.85 - 500) return `${p} would come out much shorter`;
            }
            return null;
        },
        /** One tool call: { ok, text }. Never throws for a bad call; a bad call is counted and its reason is returned. */
        async run(call) {
            const { name, args } = call;
            counts.calls += 1;
            if (call.problem) return bad(`bad call: ${call.problem}`);
            if (counts.calls > maxCalls) return bad('too many tool calls for this change; finish now', 'refused');
            if (name === 'edit') return edit(args || {});
            if (name === 'create_file') return createFile(args || {});
            const v = validate(name, args);
            if (!v.ok) return bad(`bad call: ${v.error}`);
            switch (name) {
                case 'list_files': return listFiles();
                case 'read_file': return readFile(v.value);
                case 'search': return search(v.value);
                case 'run_checks': return runChecks();
                case 'read_console': return readConsole();
                default: return done(true, 'ok'); // finish is handled by the loop
            }
        },
    };
}
