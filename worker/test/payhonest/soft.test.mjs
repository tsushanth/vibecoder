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

// SF2: the fix pass can only improve on a draft that would have shipped with warnings, never lose it
const BROKEN = reply(FAKE).replace('</body>', '<script>function (</script></body>');
const run2 = (texts, extra = {}) => generateApp({ prompt: 'a shop', llm: llm(texts), models: ['m1'], rules: 'R', check, soft: isHonestProblem, ...extra });

test('SF2: a draft with only an honest finding whose fix pass breaks the syntax ships the first draft with its warning', async () => {
    const r = await run2([reply(FAKE), BROKEN]);
    assert.equal(r.ok, true); assert.deepEqual(findingIds(r.warnings), ['PH01']);
    assert.equal(r.files['index.html'], HTML(FAKE), 'the first draft, not the broken one');
});

test('SF2: the same fall-back when the fix pass returns no files, only prose, or an error', async () => {
    for (const second of ['Sorry, I cannot do that.', '<file path="index.html">']) {
        const r = await run2([reply(FAKE), second]);
        assert.equal(r.ok, true, second.slice(0, 20)); assert.ok(r.files['index.html'].includes('Pagamento aprovado'));
    }
    const failing = { async chat() { if (failing.n++ === 0) return { text: reply(FAKE), costUsd: 0 }; throw Object.assign(new Error('provider down'), { name: 'ProviderError' }); }, n: 0 };
    const r = await generateApp({ prompt: 'a shop', llm: failing, models: ['m1'], rules: 'R', check, soft: isHonestProblem });
    assert.equal(r.ok, true); assert.deepEqual(findingIds(r.warnings), ['PH01']);
});

test('SF2: a fix pass that fixes it still ships the fixed draft clean, and one that leaves a finding ships the LATEST draft', async () => {
    const clean = reply('<button onclick="pagar()">Pagar</button><p>Aguardando pagamento</p>');
    const a = await run2([reply(FAKE), clean]); assert.equal(a.files['index.html'].includes('Aguardando'), true); assert.equal(a.warnings, undefined);
    const later = reply(FAKE.replace('Pagar', 'Pagar agora'));
    const b = await run2([reply(FAKE), later]); assert.equal(b.files['index.html'].includes('Pagar agora'), true); assert.deepEqual(findingIds(b.warnings), ['PH01']);
});

test('SF2: never for a first draft with a real problem: a syntax error, or any non-honest finding, still fails the build', async () => {
    const r1 = await run2([BROKEN, BROKEN]); assert.equal(r1.ok, false); assert.equal(r1.cause, 'check_failed');
    const mixed = (files) => { const s = check(files); return files['index.html'].includes('STRAYVIBE') ? { ok: false, hasApp: true, problems: [...s.problems, 'vibe.db is used but the app has no table'] } : s; };
    const stray = reply(FAKE + '<!--STRAYVIBE-->');
    const r2 = await run2([stray, BROKEN], { check: mixed }); assert.equal(r2.ok, false); assert.equal(r2.cause, 'check_failed');
});

test('SF2: never for a first draft that fails the safety scan (leak, exfiltration, hard-coded key), and the scan still guards what ships', async () => {
    const seen = [];
    const scan = async (files) => { seen.push(files['index.html'].includes('Pagamento')); return { ok: false, problems: ['hardcoded secret'] }; };
    const r = await run2([reply(FAKE), BROKEN], { scan });
    assert.equal(r.ok, false); assert.equal(r.cause, 'scan_failed');
    assert.ok(seen.length >= 1);
    // the first draft is clean for the scan, the fix pass writes a leak into what it returns: the first draft is what ships
    const leaky = reply(FAKE + '<script>var k="LEAK";</script>');
    const scan2 = async (files) => (files['index.html'].includes('LEAK') ? { ok: false, problems: ['hardcoded secret'] } : { ok: true });
    const r2 = await run2([reply(FAKE), leaky], { scan: scan2 });
    assert.equal(r2.ok, true); assert.equal(r2.files['index.html'].includes('LEAK'), false);
});
