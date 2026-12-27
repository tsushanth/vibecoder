// Failures of the checks that need no judgement, put right without another model call (lib/generate.js runs this on every draft before
// it is checked), and the place in the code that goes with a problem, for the repair call that is still needed. The checks themselves
// are not changed: what comes out of here is checked like any draft, so a table the schema does not declare is refused as before.
//   1. vibe.db.from(NAME) becomes vibe.db.from("todos") only when NAME can only ever be that one text (see constants()).
//   2. A table this change declared and the app never uses is taken out of the schema; the file goes when no table is left.
//   3. A table the app already had is never taken out: it may hold people's rows. It is only left out of what the check looks at.
//      A schema the app had and a change sent back empty or without tables (the only way a change can "remove" a file) is put back.
import vm from 'node:vm';
import { SCHEMA_FILE, matching, parseSchemaFile, scanDbUse, skipString, splitArgs } from './dataschema.js';

const CODE = /\.(html?|js|mjs)$/i;
const isSdk = (p) => /(^|\/)(vibe|vibedata)\.js$/.test(p);
const codeOf = (files) => Object.entries(files).filter(([p, c]) => CODE.test(p) && !isSdk(p) && typeof c === 'string');
const NAME = '[A-Za-z_$][\\w$]*';
const LITERAL = /^(["'`])([A-Za-z0-9_]{1,64})\1$/;
const esc = (s) => s.replace(/[$]/g, '\\$&');
const word = (name) => new RegExp(`(?<![\\w$])${esc(name)}(?![\\w$])`, 'g');
const ASSIGNS = /^\s*(?:=(?![=>])|\+\+|--|(?:\*\*|\?\?|&&|\|\||<<|>>>?|[-+*/%&|^])=(?!=))/;

/** True when the text at `at` sits in brackets that could make it a name being declared or written to: (a) => , function f(a) {, [a] = x, for (a of x). */
function couldBind(s, at) {
    for (let i = at, crossed = 0; i < s.length && crossed < 6; i++) {
        const c = s[i];
        if (c === '"' || c === "'" || c === '`') { i = skipString(s, i) - 1; continue; }
        if (c === '(' || c === '[' || c === '{') { const e = matching(s, i); if (e < 0) return true; i = e; continue; }
        if (c === ';') return false;
        if (c !== ')' && c !== ']' && c !== '}') continue;
        crossed += 1;
        const after = s.slice(i + 1, i + 40);
        if (c === ')' && /^\s*(?:=>|\{)/.test(after)) return true;
        if (c !== ')' && /^\s*(?:=(?!=)|of\b|in\b)/.test(after)) return true;
    }
    return false;
}

/** The one `const NAME = value` of the whole project, when that name is bound nowhere else and `allowed` accepts every other mention. Otherwise null. */
function onlyConst(code, name, allowed) {
    let found = null;
    for (const [, s] of code) {
        for (const m of s.matchAll(word(name))) {
            const before = s.slice(Math.max(0, m.index - 200), m.index);
            const end = m.index + name.length;
            if (/(?:^|[^.])\.\s*$/.test(before)) continue; // x.NAME is another thing with the same name
            if (/(?:^|[^\w$.])const\s+$/.test(before) && /^\s*=(?![=>])/.test(s.slice(end, end + 20))) {
                if (found) return null;
                const from = end + /^\s*=\s*/.exec(s.slice(end))[0].length;
                found = { s, from };
                continue;
            }
            if (/(?:\b(?:const|let|var|function|class|import|async|get|set)\s+\*?\s*|\+\+|--|\.\.\.)$|\b(?:let|var|const)\b[^;(){}]*,\s*$/.test(before)) return null;
            const after = s.slice(end, end + 60);
            if (/^\s*=>/.test(after) || ASSIGNS.test(after) || /^\s*(?:of|in)\b/.test(after)) return null;
            if (!allowed(s, m.index, end) || couldBind(s, end)) return null;
        }
    }
    return found;
}

const valueText = ({ s, from }) => /^(["'`])[A-Za-z0-9_]{1,64}\1(?=\s*(?:[;,\n]|$))/.exec(s.slice(from, from + 80))?.[0];

/** The text an argument of vibe.db.from always is, or null. Forms: `todos`, NAME, NAMES.key, NAMES["key"]. */
function constantOf(code, arg) {
    const plain = LITERAL.exec(arg);
    if (plain) return plain[2];
    if (new RegExp(`^${NAME}$`).test(arg)) {
        const c = onlyConst(code, arg, () => true);
        const v = c && valueText(c);
        return v ? LITERAL.exec(v)?.[2] ?? null : null;
    }
    const member = new RegExp(`^(${NAME})(?:\\.(${NAME})|\\[\\s*(["'])([\\w$]+)\\3\\s*\\])$`).exec(arg);
    if (!member) return null;
    const key = member[2] || member[4];
    // the object may only be read, one named key at a time: handed to anything else, it could be changed there
    const c = onlyConst(code, member[1], (s, at, end) => {
        const before = s.slice(Math.max(0, at - 30), at);
        const read = /^(?:\.[A-Za-z_$][\w$]*|\[\s*(["'])[\w$]+\1\s*\])/.exec(s.slice(end, end + 80));
        if (!read) return /\bObject\.(?:keys|values|entries)\(\s*$/.test(before);
        const rest = s.slice(end + read[0].length, end + read[0].length + 20);
        return !ASSIGNS.test(rest) && !/^\s*(?:of|in)\b/.test(rest) && !/(?:\bdelete\s+|\+\+|--)$/.test(before);
    });
    if (!c) return null;
    let open = c.from;
    const frozen = /^Object\.freeze\(\s*/.exec(c.s.slice(open));
    if (frozen) open += frozen[0].length;
    if (c.s[open] !== '{') return null;
    const close = matching(c.s, open);
    if (close < 0 || !(frozen ? /^\s*\)\s*(?:[;,\n]|$)/ : /^\s*(?:[;,\n]|$)/).test(c.s.slice(close + 1, close + 40))) return null;
    let value = null;
    for (const part of splitArgs(c.s.slice(open + 1, close))) {
        const p = /^(?:([A-Za-z_$][\w$]*)|(["'])([\w$]+)\2)\s*:\s*([\s\S]+)$/.exec(part);
        if (!p) return null; // a spread, a computed key, a method, a comment: not certain any more
        if ((p[1] || p[3]) !== key) continue;
        if (value !== null) return null;
        value = LITERAL.exec(p[4].trim())?.[2] ?? null;
        if (value === null) return null;
    }
    return value;
}

/** `const db = vibe.db` used only as db.from(...): written out, so that the check can see which tables are used. */
function writeOutAlias(files) {
    const code = codeOf(files);
    const names = new Set(code.flatMap(([, s]) => [...s.matchAll(new RegExp(`\\bconst\\s+(${NAME})\\s*=\\s*(?:window\\.)?vibe\\.db\\s*(?:;|\\n)`, 'g'))].map((m) => m[1])));
    if (names.size !== 1) return null;
    const [name] = names;
    if (name === 'vibe') return null;
    if (!onlyConst(code, name, (s, at, end) => !/[.\w$]$/.test(s.slice(0, at).slice(-1)) && /^\s*\.\s*from\s*\(/.test(s.slice(end, end + 30)))) return null;
    const out = { ...files };
    for (const [p, s] of code) {
        out[p] = s.replace(new RegExp(`\\bconst\\s+${esc(name)}\\s*=\\s*(?:window\\.)?vibe\\.db[ \\t]*;?`), '')
            .replace(new RegExp(`(?<![\\w$.])${esc(name)}(?=\\s*\\.\\s*from\\s*\\()`, 'g'), 'vibe.db');
    }
    return out;
}

/** Rewrites what can only be one table name. */
function writeOutNames(files) {
    const code = codeOf(files);
    let n = 0;
    const out = { ...files };
    for (const [p, s] of code) {
        let next = ''; let last = 0;
        for (const m of s.matchAll(/\bvibe\.db\s*\.\s*from\s*\(/g)) {
            const open = m.index + m[0].length - 1;
            const close = matching(s, open);
            if (close < 0) continue;
            const arg = s.slice(open + 1, close).trim();
            if (!arg || /^(["'])[^"'\\$`]*\1$/.test(arg)) continue;
            if (/=\s*(["'])(?:(?!\1).)*$/.test(s.slice(Math.max(0, m.index - 300), m.index))) continue; // in an attribute or a string: a quote could end it
            const value = constantOf(code, arg);
            if (value === null) continue;
            next += `${s.slice(last, open + 1)}"${value}"`; last = close; n += 1;
        }
        if (last) out[p] = next + s.slice(last);
    }
    return n ? { files: out, n } : null;
}

// Every way the app's code touches the SDK must be one the check can read; otherwise "never used" is only "not seen".
const PLAIN_VIBE = /^\.(?:auth|storage|api|ai|pay|notify|device|verify)\b|^\.db\s*\.\s*from\s*\(/;
function usesAreVisible(files) {
    return codeOf(files).every(([, s]) => [...s.matchAll(/(?<![\w$"'`/-])vibe(?![\w$-])/g)].every((m) => {
        const after = s.slice(m.index + 4, m.index + 40);
        if (PLAIN_VIBE.test(after) || /^\.(?:js|schema\.json|manifest\.json|jobs\.json)\b/.test(after)) return true;
        const before = s.slice(Math.max(0, m.index - 30), m.index).replace(/window\.$/, '');
        return /^\s*&&/.test(after) || /(?:\btypeof\s+|!\s*)$/.test(before) || /\bif\s*\(\s*$/.test(before) && /^\s*\)/.test(after);
    })) && !/\[\s*["'`](?:vibe|db)["'`]\s*\]/.test(codeOf(files).map(([, s]) => s).join('\n'));
}

const tablesOf = (files) => { const r = parseSchemaFile(files?.[SCHEMA_FILE]); return r.ok ? Object.keys(r.spec.tables) : null; };

const JOBS = /(^|\/)vibe\.jobs\.json$/; // a scheduled job may fill a table the pages never name

/** The declared tables the app never uses, split by whether the app had them before this change. null when that is not certain. */
function unusedTables(files, before) {
    const declared = tablesOf(files);
    if (!declared || Object.keys(files).some((p) => JOBS.test(p))) return null;
    const scan = scanDbUse(files);
    if (scan.nonLiteral || !usesAreVisible(files)) return null;
    const had = typeof before?.[SCHEMA_FILE] === 'string' ? tablesOf(before) : [];
    if (!had) return null; // the old schema cannot be read: nothing is known about what it holds
    const used = new Set(scan.calls.map((c) => c.table));
    if ([...used].some((t) => !declared.includes(t))) return null; // the names do not match: more likely a wrong name than a spare table
    const unused = declared.filter((t) => !used.has(t));
    return { fresh: unused.filter((t) => !had.includes(t)), kept: unused.filter((t) => had.includes(t)), all: declared.length };
}

function withoutTables(files, names) {
    if (!names.length) return files;
    const spec = JSON.parse(files[SCHEMA_FILE]);
    for (const t of names) delete spec.tables[t];
    const { [SCHEMA_FILE]: _gone, ...rest } = files;
    return Object.keys(spec.tables).length ? { ...files, [SCHEMA_FILE]: `${JSON.stringify(spec, null, 2)}\n` } : rest;
}

/**
 * The draft with the schema the app already had put back, when the draft no longer calls vibe.db and sent the schema empty, unreadable
 * or with no table left. A change cannot delete a file, so that is how a model "removes" one, and the check then failed every such
 * change ("vibe.schema.json is empty", "... is present but the app never calls vibe.db"). The old schema is what ships anyway: an
 * empty or invalid one is dropped from what is written (lib/vibe.js injectSdk) and the old file stays in the repo, and its tables may
 * hold people's rows (rule 3). forCheck then leaves those tables out of the check. null when this does not apply.
 */
function keptSchema(files, before) {
    const old = before?.[SCHEMA_FILE];
    const now = files[SCHEMA_FILE];
    if (typeof now !== 'string' || typeof old !== 'string' || now === old || !tablesOf(before)?.length) return null;
    const parsed = parseSchemaFile(now);
    if (parsed.ok && Object.keys(parsed.spec.tables).length) return null; // a real schema: judged as it is
    if (scanDbUse(files).used) return null; // the app uses tables: a broken schema is a real fault
    return { ...files, [SCHEMA_FILE]: old };
}

/**
 * files: a whole draft. before: the app as it was before this change ({} or null for a new app).
 * Returns { files, did: [codes] }; did is for the outcome log. Never throws: when in doubt the draft goes on as it was.
 */
export function autoFix(files, before = null) {
    const did = [];
    let out = files;
    try {
        const kept = keptSchema(out, before);
        if (kept) { out = kept; did.push('kept_schema'); }
        if (codeOf(files).some(([, s]) => /\bvibe\.db\b/.test(s))) {
            const a = writeOutAlias(out);
            if (a) { out = a; did.push('db_alias'); }
            const n = writeOutNames(out);
            if (n) { out = n.files; did.push('table_name'); }
        }
        const u = typeof out[SCHEMA_FILE] === 'string' ? unusedTables(out, before) : null;
        if (u?.fresh.length) { out = withoutTables(out, u.fresh); did.push(out[SCHEMA_FILE] ? 'unused_table' : 'unused_schema'); }
    } catch { return { files, did: [] }; }
    return { files: out, did };
}

/** What the check should look at: the draft without the unused tables the app already had. They stay in what is delivered. */
export function forCheck(files, before = null) {
    try {
        const u = before && typeof files[SCHEMA_FILE] === 'string' ? unusedTables(files, before) : null;
        return u?.kept.length ? withoutTables(files, u.kept) : files;
    } catch { return files; }
}

// ---- where a problem is ---------------------------------------------------------------------------------------------------------

const SKIP_SCRIPT = /\bsrc\s*=|type\s*=\s*["']?(module|importmap|application\/json|application\/ld\+json|text\/template|text\/x-template)/i;
const MAX_PLACES = 3;

function syntaxPlace(file, code, offset = 0) {
    try { new vm.Script(code, { filename: 'draft', lineOffset: offset }); return null; } catch (e) {
        const [first = '', , mark = ''] = String(e?.stack).split('\n');
        const line = Number(/^draft:(\d+)/.exec(first)?.[1]);
        return line ? { file, line, col: Math.max(0, mark.indexOf('^')) } : null;
    }
}

function placesOf(files, problem) {
    const syntax = /^syntax error in (.+?)(?: inline script \d+)?: /.exec(problem);
    if (syntax && typeof files[syntax[1]] === 'string') {
        const file = syntax[1]; const s = files[file];
        if (!/\.html?$/i.test(file)) return [syntaxPlace(file, s)];
        for (const m of s.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)) {
            if (SKIP_SCRIPT.test(m[1]) || !m[2].trim()) continue;
            const at = syntaxPlace(file, m[2], s.slice(0, m.index + m[0].indexOf('>') + 1).split('\n').length - 1);
            if (at) return [at];
        }
        return [];
    }
    const named = [...problem.matchAll(/([\w./-]+) line (\d+)/g)].filter((m) => typeof files[m[1]] === 'string').map((m) => ({ file: m[1], line: Number(m[2]), col: 0 }));
    if (named.length) return named;
    const id = /(?:^|\s)([A-Za-z_$][\w$]*) is not defined|Cannot access '([A-Za-z_$][\w$]*)' before init/.exec(problem);
    if (!/^runtime error/.test(problem) || !id) return [];
    const out = [];
    for (const [file, s] of codeOf(files)) s.split('\n').forEach((l, i) => { const at = l.search(word(id[1] || id[2])); if (at >= 0 && out.length < MAX_PLACES) out.push({ file, line: i + 1, col: at }); });
    return out;
}

/** The lines a repair has to look at, with their neighbours, or '' when no problem has a known place. For the model only: never logged. */
export function whereItIs(files, problems) {
    const seen = new Set(); const parts = [];
    for (const p of problems || []) {
        for (const at of placesOf(files || {}, String(p))) {
            if (!at || parts.length >= MAX_PLACES || seen.has(`${at.file}:${at.line}`)) continue;
            seen.add(`${at.file}:${at.line}`);
            const lines = files[at.file].split('\n');
            if (at.line < 1 || at.line > lines.length) continue;
            const rows = [];
            for (let n = Math.max(1, at.line - 3); n <= Math.min(lines.length, at.line + 3); n++) {
                const l = lines[n - 1]; const from = n === at.line && l.length > 240 ? Math.max(0, at.col - 120) : 0;
                rows.push(`${n === at.line ? '>' : ' '} ${n}: ${from ? '...' : ''}${l.slice(from, from + 240)}${l.length > from + 240 ? '...' : ''}`);
            }
            parts.push(`${at.file}, line ${at.line}:\n${rows.join('\n')}`);
        }
    }
    return parts.join('\n\n');
}
