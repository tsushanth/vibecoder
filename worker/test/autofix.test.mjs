// Check failures put right without a model call (lib/autofix.js), the second repair that quotes the lines, and edits that fit with other spacing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoFix, forCheck, whereItIs } from '../lib/autofix.js';
import { schemaProblems, SCHEMA_FILE } from '../lib/dataschema.js';
import { staticChecks } from '../lib/checks.js';
import { applyEdits, editProblemCode, parseEdits } from '../lib/edits.js';
import { generateApp } from '../lib/generate.js';
import { CHECK_ORIGIN, placeInApp } from '../lib/browsercheck.js';

const AUTH = 'vibe.auth.onChange(show);';
const schema = (...names) => JSON.stringify({ version: 1, tables: Object.fromEntries(names.map((n) => [n, { access: 'owner', columns: { title: { type: 'text' } } }])) });
const page = (js) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>t</title><script src="vibe.js"></script></head><body><p>${'x'.repeat(220)}</p><script>\nfunction show() {}\n${AUTH}\n${js}\n</script></body></html>`;
const app = (js, tables = ['todos'], more = {}) => ({ 'index.html': page(js), [SCHEMA_FILE]: schema(...tables), ...more });
const LITERAL = /must be a string literal table name/;
const fixed = (js, tables, more) => { const r = autoFix(app(js, tables, more), {}); return { ...r, problems: schemaProblems(r.files) }; };

test('a table name that can only be one text is written out, and the app passes the unchanged check', () => {
    for (const js of [
        "const T = 'todos';\nvibe.db.from(T).select();",
        "const T = 'todos'\nfunction load() { return vibe.db.from(T).select(); }\nconsole.log(T);",
        'const T = { list: "todos", other: "notes" };\nvibe.db.from(T.list).select();',
        "const T = Object.freeze({ list: 'todos' });\nvibe.db.from(T['list']).select(); Object.keys(T);",
        'vibe.db.from(`todos`).select();',
        "const db = vibe.db;\ndb.from('todos').select(); db.from('todos').delete([{ col: 'id', op: 'eq', val: 1 }]);",
    ]) {
        const before = schemaProblems(app(js));
        assert.ok(before.length > 0, `refused before: ${js}`);
        const r = fixed(js);
        assert.deepEqual(r.problems, [], js);
        assert.ok(r.did.includes('table_name') || r.did.includes('db_alias'), js);
        assert.match(r.files['index.html'], /vibe\.db\.from\(["']todos["']\)/);
    }
});

test('a constant in another file is followed too', () => {
    const r = autoFix(app('vibe.db.from(T).select();', ['todos'], { 'config.js': "const T = 'todos';\n" }), {});
    assert.match(r.files['index.html'], /from\("todos"\)/);
});

test('anything that could be another text at run time is left alone and still refused', () => {
    for (const js of [
        "let T = 'todos';\nvibe.db.from(T).select();",
        "const T = pick();\nvibe.db.from(T).select();",
        "const T = 'to' + 'dos';\nvibe.db.from(T).select();",
        "const T = 'todos' + x;\nvibe.db.from(T).select();",
        "const T = 'todos';\nfunction f(T) { return vibe.db.from(T).select(); }",
        "const T = 'todos';\nconst f = (a, T) => vibe.db.from(T).select();",
        "const T = 'todos';\nconst f = (T, sep = ';') => vibe.db.from(T).select();",
        "const T = 'todos';\nconst f = T => vibe.db.from(T).select();",
        "const T = 'todos';\nfunction f() { const { T } = row; return vibe.db.from(T).select(); }",
        "const T = 'todos';\nfunction f() { let a, T; return vibe.db.from(T).select(); }",
        "const T = 'todos';\nfor (const T of names) vibe.db.from(T).select();",
        "const T = 'todos';\ntry { x(); } catch (T) { vibe.db.from(T).select(); }",
        "const T = 'todos';\n{ const T = 'notes'; vibe.db.from(T).select(); }",
        "function q(name) { return vibe.db.from(name).select(); }\nq('todos');",
        "const T = { list: 'todos' };\nT.list = other;\nvibe.db.from(T.list).select();",
        "const T = { list: 'todos' };\nchange(T);\nvibe.db.from(T.list).select();",
        "const T = { list: 'todos' };\nconst U = T;\nvibe.db.from(T.list).select();",
        "const T = { list: 'todos' };\n[T.list] = names;\nvibe.db.from(T.list).select();",
        "const T = { list: 'todos' };\nfor (T.list of names) go();\nvibe.db.from(T.list).select();",
        "const T = { list: 'todos' };\ndelete T.list;\nvibe.db.from(T.list).select();",
        "const T = { list: 'todos', ...more };\nvibe.db.from(T.list).select();",
        "const T = { list: 'todos', list: 'notes' };\nvibe.db.from(T.list).select();",
        "const T = { list: 'todos' };\nvibe.db.from(T[key]).select();",
        'vibe.db.from(`${name}`).select();',
    ]) {
        const r = fixed(js, ['todos', 'notes']);
        assert.ok(!r.did.includes('table_name'), js);
        assert.ok(r.problems.some((p) => LITERAL.test(p)), js);
        assert.deepEqual(JSON.parse(r.files[SCHEMA_FILE]), JSON.parse(schema('todos', 'notes')), 'and no table is taken out while the use is unknown');
    }
});

test('a name written out still has to be a declared table', () => {
    const r = fixed("const T = 'secrets';\nvibe.db.from(T).select();\nvibe.db.from('todos').select();");
    assert.ok(r.problems.some((p) => /"secrets"\) uses a table that is not declared/.test(p)));
});

test('the repair message names the file, the line and a form the check accepts', () => {
    const files = app("function q(name) { return vibe.db.from(name).select(); }\nq('todos');");
    const p = schemaProblems(files).find((x) => LITERAL.test(x));
    assert.match(p, /index\.html line 4/);
    const form = /const tables = .*\.select\(\)/.exec(p)[0];
    assert.deepEqual(schemaProblems(app(form, ['todos', 'notes'])), [], form);
});

test('a table declared by this change and never used is taken out; with no table left the file goes', () => {
    const one = fixed("vibe.db.from('todos').select();", ['todos', 'notes']);
    assert.deepEqual(Object.keys(JSON.parse(one.files[SCHEMA_FILE]).tables), ['todos']);
    assert.deepEqual([one.problems, one.did], [[], ['unused_table']]);
    const none = autoFix({ 'index.html': page("localStorage.setItem('a', '1');"), [SCHEMA_FILE]: schema('todos') }, { 'index.html': 'old' });
    assert.ok(!(SCHEMA_FILE in none.files)); assert.deepEqual(none.did, ['unused_schema']);
});

test('a table the app already had stays in the app and does not fail the change', () => {
    const before = app("vibe.db.from('todos').select();", ['todos', 'notes']);
    const now = app("vibe.db.from('todos').select();", ['todos', 'notes', 'extra']);
    const r = autoFix(now, before);
    assert.deepEqual(Object.keys(JSON.parse(r.files[SCHEMA_FILE]).tables), ['todos', 'notes']);
    assert.ok(schemaProblems(r.files).length > 0, 'the check itself is unchanged');
    assert.deepEqual(schemaProblems(forCheck(r.files, before)), []);
    // the app stopped using the database: its tables stay
    const off = { 'index.html': page('go();'), [SCHEMA_FILE]: schema('todos') };
    assert.equal(autoFix(off, before).files[SCHEMA_FILE], off[SCHEMA_FILE]);
    assert.deepEqual(schemaProblems(forCheck(off, before)), []);
});

test('nothing is taken out when the use of tables cannot be seen', () => {
    for (const js of ['const { db } = vibe;\ndb.from("notes").select();', 'const v = vibe;\nv.db.from("notes").select();', 'start(vibe);', 'const d = window.vibe.db; go(d);', 'window["vibe"].db.from("notes")', 'vibe["db"].from("notes")']) {
        const files = app(`vibe.db.from('todos').select();\n${js}`, ['todos', 'notes']);
        assert.equal(autoFix(files, {}).files[SCHEMA_FILE], files[SCHEMA_FILE], js);
        assert.equal(forCheck(files, files), files, js);
    }
    // the code asks for a table under a name that is not declared: the repair needs to see both names
    const wrong = app("vibe.db.from('tasks').select();", ['todos']);
    assert.equal(autoFix(wrong, {}).files, wrong); assert.ok(schemaProblems(wrong).some((p) => /"tasks".*not declared/.test(p)));
    const jobs = app("vibe.db.from('todos').select();", ['todos', 'notes'], { 'vibe.jobs.json': '{}' });
    assert.equal(autoFix(jobs, {}).files, jobs);
    const broken = app("vibe.db.from('todos').select();", ['todos', 'notes']);
    assert.equal(autoFix(broken, { [SCHEMA_FILE]: '{not json' }).files[SCHEMA_FILE], broken[SCHEMA_FILE]);
    assert.equal(autoFix(app("if (window.vibe && vibe.auth) vibe.db.from('todos').select();", ['todos', 'notes']), {}).did[0], 'unused_table');
});

test('an app that needs nothing comes back as the same object', () => {
    const files = app("vibe.db.from('todos').select();");
    assert.equal(autoFix(files, {}).files, files); assert.equal(forCheck(files, files), files);
});

// ---------- where a problem is
test('syntax errors are quoted with their line and neighbours, in a script file and inside the page', () => {
    const js = 'let a = 1;\nlet b = 2;\ncall(a, b;\nlet c = 3;\n';
    const inJs = whereItIs({ 'app.js': js }, staticChecks({ 'index.html': page(''), 'app.js': js }).problems);
    assert.match(inJs, /app\.js, line 3:/); assert.match(inJs, /> 3: call\(a, b;/); assert.match(inJs, / {2}2: let b = 2;/); assert.match(inJs, / {2}4: let c = 3;/);
    const files = { 'index.html': page('ok();\ncall(1, 2;\nok();') };
    const line = files['index.html'].split('\n').indexOf('call(1, 2;') + 1;
    assert.match(whereItIs(files, staticChecks(files).problems), new RegExp(`index\\.html, line ${line}:[\\s\\S]*> ${line}: call\\(1, 2;`));
});
test('runtime errors: by line when the browser gave one, by name otherwise; unknown places give nothing', () => {
    const files = { 'index.html': page('one();\npeople.forEach(draw);\ntwo();') };
    const n = files['index.html'].split('\n').indexOf('people.forEach(draw);') + 1;
    const says = 'runtime error when the page loads or a control is clicked:';
    assert.match(whereItIs(files, [`${says} people is not defined`]), new RegExp(`> ${n}: people`));
    assert.match(whereItIs(files, [`${says} Cannot read properties of null (reading 'x') (index.html line ${n})`]), new RegExp(`> ${n}: people`));
    assert.equal(whereItIs(files, [`${says} Cannot read properties of null (reading 'x')`, 'missing viewport meta']), '');
    assert.ok(whereItIs({ 'a.js': `${'y'.repeat(5000)}; call(a b)` }, ['syntax error in a.js: missing )']).length < 400, 'a long line is cut around the place');
});
test('the browser check adds file and line for the app\'s own files only', () => {
    const e = (path) => ({ stack: `TypeError: x\n    at go (${CHECK_ORIGIN}/${path}:12:5)` });
    assert.equal(placeInApp(e('index.html'), { 'index.html': '' }), ' (index.html line 12)');
    assert.equal(placeInApp(e('vibe.js'), { 'vibe.js': '' }), ''); assert.equal(placeInApp(e('gone.js'), {}), ''); assert.equal(placeInApp({}, {}), ''); assert.equal(placeInApp(null, {}), '');
});

// ---------- the loop
const BAD = page('call(1, 2;'); const GOOD = page('call(1, 2);');
const file = (p, c) => `<file path="${p}">\n${c}\n</file>`;
function build(replies, { ms = 1000, ...extra } = {}) {
    const clock = { t: 0 }; const calls = [];
    const llm = { isOpen: () => false, chat: async (o) => { calls.push({ ...o, messages: o.messages.map((m) => ({ ...m })) }); clock.t += ms; const r = replies[Math.min(calls.length - 1, replies.length - 1)]; if (r instanceof Error) throw r; return { text: r, costUsd: 0.001 }; } };
    return generateApp({ kind: 'tweak', prompt: 'p', existing: { 'index.html': GOOD.replace('2);', '3);') }, rules: 'R', models: ['a', 'b'], llm, now: () => clock.t, check: (f) => staticChecks(f, { vibe: true }), ...extra }).then((r) => ({ r, calls }));
}
test('a located failure gets a second repair by the same model; both quote the line and their time is logged', async () => {
    const { r, calls } = await build([file('index.html', BAD), file('index.html', BAD), file('index.html', GOOD)]);
    assert.equal(r.ok, true); assert.equal(r.model, 'a'); assert.equal(calls.length, 3);
    for (const c of calls.slice(1)) assert.match(c.messages.at(-1).content, /> \d+: call\(1, 2;/);
    assert.deepEqual([r.attempts[0].repairMs, r.attempts[0].extraRepair, r.fixes], [[1000, 1000], true, 2]);
    assert.ok(!JSON.stringify(r.attempts).includes('call(1'), 'code is never logged');
});
test('no second repair when the time is short, when it was used, or when the place is unknown', async () => {
    const late = await build([file('index.html', BAD)], { ms: 100000 });
    assert.deepEqual(late.calls.map((c) => c.model), ['a', 'a', 'b', 'b']);
    const once = await build([file('index.html', BAD)]);
    assert.deepEqual(once.calls.map((c) => c.model), ['a', 'a', 'a', 'b', 'b'], 'once per build, and the next model keeps its turns');
    const vague = await build([file('index.html', GOOD)], { check: async () => ({ ok: false, problems: ['something is off'] }) });
    assert.deepEqual(vague.calls.map((c) => c.model), ['a', 'a', 'b', 'b']);
});
test('a second repair that gets no answer leaves the verdict as it was and goes on to the next model', async () => {
    const { r, calls } = await build([file('index.html', BAD), file('index.html', BAD), new Error('timeout'), file('index.html', GOOD)]);
    assert.equal(r.ok, true); assert.equal(r.model, 'b'); assert.equal(calls.length, 4);
    assert.equal(r.attempts[0].cause, 'check_failed'); assert.equal(calls[2].timeoutMs, 90000);
});
test('a change with a constant name and a forgotten table is delivered on the first call', async () => {
    const { r, calls } = await build([`${file('index.html', page("const T = 'todos';\nvibe.db.from(T).select();"))}\n${file(SCHEMA_FILE, schema('todos', 'notes'))}`]);
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(calls.length, 1); assert.deepEqual(r.attempts[0].auto, ['table_name', 'unused_table']);
    assert.deepEqual(Object.keys(JSON.parse(r.files[SCHEMA_FILE]).tables), ['todos']);
});
test('during a repair, "already had" still means before the change, not the draft being repaired', async () => {
    const bad = `${file('index.html', page("vibe.db.from('todos').select(;"))}\n${file(SCHEMA_FILE, schema('todos', 'notes'))}`;
    const { r } = await build([bad, file('index.html', page("vibe.db.from('todos').select();"))], { edits: true });
    assert.equal(r.ok, true, JSON.stringify(r.attempts));
    assert.deepEqual(Object.keys(JSON.parse(r.files[SCHEMA_FILE]).tables), ['todos']);
});
test('an app with an old unused table can be changed, and keeps the table', async () => {
    const old = { 'index.html': GOOD, [SCHEMA_FILE]: schema('todos') };
    const { r, calls } = await build([file('index.html', GOOD.replace('2);', '9);'))], { existing: old });
    assert.equal(r.ok, true); assert.equal(calls.length, 1); assert.equal(r.files[SCHEMA_FILE], old[SCHEMA_FILE]);
});

// ---------- edits
const SRC = 'function a() {\n    if (x) {\n        go();   \n    }\n}\nfunction b() {\n    stop();\n}\n';
const ed = (find, replace, path = 'app.js') => applyEdits({ 'app.js': SRC }, [{ path, find, replace }]);
test('quoted lines with other spacing at their ends apply when there is one such place, with the file\'s indentation', () => {
    const r = ed('if (x) {\n    go();\n}', 'if (x) {\n    go();\n    log();\n}');
    assert.equal(r.ok, true); assert.equal(r.loose, 1);
    assert.equal(r.files['app.js'], SRC.replace('        go();   \n', '        go();\n        log();\n'));
    assert.equal(ed('  stop();  ', '  halt();  ').files['app.js'], SRC.replace('stop()', 'halt()'));
    assert.equal(ed('stop();', 'halt();').loose, undefined, 'an exact match is not counted');
});
test('several possible places, or other words, are refused as before', () => {
    const twice = { 'app.js': 'a {\n  x();\n}\nb {\n    x();\n}\n' };
    assert.equal(applyEdits(twice, [{ path: 'app.js', find: ' {\n x();\n}', replace: 'q' }]).ok, false);
    const same = { 'app.js': 'if (q) {\n  x();\n}\nif (q) {\n    x();\n}\n' };
    assert.match(applyEdits(same, [{ path: 'app.js', find: 'if (q) {\nx();\n}', replace: 'q' }]).problem, /more than once/);
    assert.match(ed('if (y) {\n    go();\n}', 'q').problem, /not in the file/);
    assert.match(ed('if (x) {  go();', 'q').problem, /not in the file/);
});
test('a file named without its folder is found when only one has that name', () => {
    const files = { 'js/app.js': SRC, 'index.html': 'h' };
    assert.equal(applyEdits(files, [{ path: 'app.js', find: 'stop();', replace: 'halt();' }]).ok, true);
    assert.match(applyEdits({ ...files, 'old/app.js': SRC }, [{ path: 'app.js', find: 'stop();', replace: 'x' }]).problem, /no such file/);
});
test('a block without its closing tag is read; one without a replacement is not; reasons have fixed codes', () => {
    const b = (end) => `<edit path='app.js'>\n<find>\nstop();\n</find>\n<replace>\nhalt();\n</replace>${end}`;
    assert.equal(parseEdits(`${b('\n')}${b('\n</edit>')}`).length, 2); assert.equal(parseEdits(b('')).length, 1);
    assert.equal(parseEdits('<edit path="app.js">\n<find>\nx\n</find>\n</edit>'), null);
    // words after a complete pair are not part of it (29 Dec 2026: such replies were refused whole and rewritten file by file)
    assert.deepEqual(parseEdits(`${b('\nand some words')}`), [{ path: 'app.js', find: 'stop();', replace: 'halt();' }]);
    assert.deepEqual(['quoted text is not in the file', 'quoted text occurs more than once', 'an edit block could not be read', 'no such file: secret-name.js', 'too many edits', 'the edits replace too much of the file', '?'].map(editProblemCode), ['not_found', 'ambiguous', 'unreadable', 'no_file', 'too_many', 'too_big', 'other']);
});

// ---------- a schema the app keeps but no longer uses (26 Dec: changes failed "vibe.schema.json is empty" / "... never calls vibe.db")
const LOCAL = page("localStorage.setItem('a', '1');").replace(AUTH, '');
const stale = () => ({ 'index.html': LOCAL, [SCHEMA_FILE]: schema('subtitles') }); // the change before dropped vibe.db; a change cannot delete the file
const NEVER = /present but the app never calls vibe\.db/;
const passes = (draft, before) => { const r = autoFix(draft, before); return { ...r, problems: staticChecks(forCheck(r.files, before), { vibe: true }).problems }; };

test('a stale schema the change sent back empty, unreadable or without tables is put back and does not fail the change', () => {
    const before = stale();
    assert.ok(staticChecks(before, { vibe: true }).problems.some((p) => NEVER.test(p)), 'the check itself is unchanged');
    for (const sent of ['', '  \n', '{}', '{not json', '{"version":1,"tables":{}}']) {
        const r = passes({ ...before, 'index.html': LOCAL.replace('</body>', '<p>new</p></body>'), [SCHEMA_FILE]: sent }, before);
        assert.deepEqual(r.problems, [], JSON.stringify(sent));
        assert.deepEqual(r.did, ['kept_schema']);
        assert.equal(r.files[SCHEMA_FILE], before[SCHEMA_FILE], 'the tables stay: they may hold rows');
    }
    // untouched: as before, left out of the check only
    const same = passes({ ...before, 'index.html': LOCAL.replace('</body>', '<p>new</p></body>') }, before);
    assert.deepEqual([same.problems, same.did], [[], []]);
});

test('a broken schema still fails when the app uses tables, or when there was no schema before', () => {
    const before = app("vibe.db.from('todos').select();", ['todos']);
    const uses = passes({ ...before, [SCHEMA_FILE]: '' }, before);
    assert.deepEqual(uses.did, []); assert.ok(uses.problems.some((p) => /no vibe\.schema\.json|is empty/.test(p)), uses.problems.join('|'));
    const fresh = passes({ 'index.html': LOCAL, [SCHEMA_FILE]: '' }, { 'index.html': LOCAL });
    assert.deepEqual(fresh.did, []); assert.ok(fresh.problems.some((p) => NEVER.test(p)));
    const brandNew = passes({ 'index.html': LOCAL, [SCHEMA_FILE]: '' }, {});
    assert.deepEqual(brandNew.did, []); assert.ok(brandNew.problems.length > 0);
    // a real new schema is judged as it is
    const other = passes({ 'index.html': LOCAL, [SCHEMA_FILE]: schema('subtitles', 'more') }, stale());
    assert.deepEqual(other.problems, []); assert.deepEqual(other.did, ['unused_table']);
});

test('a change to an app with a stale schema passes when the model empties the schema', async () => {
    const before = stale();
    const llm = { isOpen: () => false, chat: async () => ({ text: `${file('index.html', LOCAL.replace('</body>', '<p>new</p></body>'))}\n${file(SCHEMA_FILE, '')}`, costUsd: 0.001 }) };
    const r = await generateApp({ kind: 'tweak', prompt: 'p', existing: before, rules: 'R', models: ['a'], llm, check: (f) => staticChecks(f, { vibe: true }) });
    assert.equal(r.ok, true, JSON.stringify(r.attempts));
    assert.equal(r.files[SCHEMA_FILE], before[SCHEMA_FILE]);
    assert.deepEqual(r.attempts[0].auto, ['kept_schema']);
});
