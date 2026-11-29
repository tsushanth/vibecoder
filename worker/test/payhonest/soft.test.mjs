// An advisory check (honest payments) can never fail a build or an edit: after the fix pass its findings ship as warnings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateApp } from '../../lib/generate.js';
import { isHonestProblem, findingIds, payHonestProblems } from '../../lib/payhonest.js';
import { staticChecks } from '../../lib/checks.js';

const HTML = (body) => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><title>t</title></head><body>${body}<!--${'x'.repeat(250)}--></body></html>`;
const reply = (body) => `<file path="index.html">\n${HTML(body)}\n</file>`;
const FAKE = '<button onclick="pagar()">Pagar</button><p>Pagamento aprovado!</p>';
const llm = (texts) => { let i = 0; const calls = []; return { calls, async chat(a) { calls.push(a.messages.length); return { text: texts[Math.min(i++, texts.length - 1)], costUsd: 0 }; } }; };
const check = (files) => { const s = staticChecks(files, { payHonest: true }); return s; };
const run = (texts, extra = {}) => generateApp({ prompt: 'a shop', llm: llm(texts), models: ['m1'], rules: 'R', check, ...extra });

test('flag off (no soft predicate): a build whose fix pass still has a finding fails as before', async () => {
    const r = await run([reply(FAKE), reply(FAKE)]);
    assert.equal(r.ok, false); assert.equal(r.cause, 'check_failed');
});

test('soft: the finding goes through one fix pass; if it is still there the build ships with a warning', async () => {
    const l = llm([reply(FAKE), reply(FAKE)]);
    const r = await generateApp({ prompt: 'a shop', llm: l, models: ['m1'], rules: 'R', check, soft: isHonestProblem });
    assert.equal(r.ok, true); assert.equal(r.fixes, 1); assert.equal(l.calls.length, 2);
    assert.deepEqual(findingIds(r.warnings), ['PH01']);
    assert.ok(r.files['index.html'].includes('Pagamento aprovado'));
});

test('soft: a fix that clears the finding ships clean, with no warnings', async () => {
    const r = await run([reply(FAKE), reply('<button onclick="pagar()">Pagar</button><p>Aguardando pagamento</p>')], { soft: isHonestProblem });
    assert.equal(r.ok, true); assert.equal(r.warnings, undefined);
});

test('soft: a real problem next to an honest finding still fails the build', async () => {
    const broken = reply(FAKE).replace('</body>', '<script>function (</script></body>');
    const r = await run([broken, broken], { soft: isHonestProblem });
    assert.equal(r.ok, false); assert.equal(r.cause, 'check_failed');
});

test('soft: the safety scan still runs on a draft shipped with warnings', async () => {
    const r = await run([reply(FAKE), reply(FAKE)], { soft: isHonestProblem, scan: async () => ({ ok: false, problems: ['hardcoded secret'] }) });
    assert.equal(r.ok, false); assert.equal(r.cause, 'scan_failed');
});

test('an edit of a saved app that trips a check in a file the model did not touch is not blocked', async () => {
    const existing = { 'index.html': HTML(FAKE), 'notes.js': 'var a = 1;' };
    const l = llm(['<file path="notes.js">\nvar a = 2;\n</file>']);
    const r = await generateApp({ prompt: 'change a', kind: 'tweak', existing, llm: l, models: ['m1'], rules: 'R', soft: isHonestProblem,
        check: (files) => staticChecks(files, { payHonest: true, payChangedPaths: Object.keys(files).filter((p) => files[p] !== existing[p]) }) });
    assert.equal(r.ok, true); assert.equal(r.warnings, undefined); assert.equal(l.calls.length, 1, 'no fix pass was needed');
    assert.ok(payHonestProblems(existing, { enabled: true }).length > 0, 'the saved app does have a finding; it is simply not judged');
});
