// Honest-payments findings are soft (like the screen check): a draft with only those still gets its browser check, is repaired, and is never
// lost for them (lib/generate.js hands over the last soft-only draft).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fullChecks } from '../../lib/browsercheck.js';
import { isHonestProblem } from '../../lib/payhonest.js';

const HTML = (body) => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><title>t</title></head><body>${body}<!--${'x'.repeat(250)}--></body></html>`;
const FAKE = '<button onclick="pagar()">Pagar</button><p>Pagamento aprovado!</p>';
const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
let hasPuppeteer = true; try { await import('puppeteer-core'); } catch { hasPuppeteer = false; }

const stub = (problems = []) => { const calls = []; const fn = async (files) => { calls.push(Object.keys(files)); return problems; }; fn.calls = calls; return fn; };

test('SF1: only honest-payments warnings: the browser check still runs, and a clean run leaves the warnings as the whole result', async () => {
    const runtime = stub([]);
    const c = await fullChecks({ 'index.html': HTML(FAKE) }, { payHonest: true, runtime });
    assert.equal(runtime.calls.length, 1, 'the browser check ran');
    assert.equal(c.ok, false); assert.equal(c.soft, true); assert.ok(c.problems.length > 0 && c.problems.every(isHonestProblem), 'the warnings are the only problems');
});

test('SF1: a runtime error next to the warnings is reported with them, so the fix pass sees both and the build no longer counts as only soft', async () => {
    const runtime = stub(['runtime error when the page loads or a control is clicked: boom']);
    const c = await fullChecks({ 'index.html': HTML(FAKE) }, { payHonest: true, runtime });
    assert.equal(c.ok, false);
    assert.ok(c.problems.some(isHonestProblem) && c.problems.some((p) => /runtime error/.test(p)));
    assert.equal(c.problems.every(isHonestProblem), false); assert.equal(c.soft, undefined, 'a runtime error is a hard failure');
});

test('SF1: any other static problem still returns before the browser check, and so does a warning when the honest check is off', async () => {
    const r1 = stub([]);
    const c = await fullChecks({ 'index.html': HTML(FAKE).replace('</body>', '<script>function (</script></body>') }, { payHonest: true, runtime: r1 });
    assert.equal(c.ok, false); assert.equal(r1.calls.length, 0, 'a syntax error: no browser check');
    const r2 = stub([]);
    const d = await fullChecks({ 'index.html': HTML(FAKE) }, { payHonest: false, runtime: r2 });
    assert.equal(d.ok, true); assert.equal(r2.calls.length, 1, 'with the check off the page is clean and is checked as before');
    const r3 = stub([]);
    const e = await fullChecks({ 'index.html': 'tiny' }, { payHonest: true, runtime: r3 });
    assert.equal(e.hasApp, false); assert.equal(r3.calls.length, 0, 'no usable app: nothing to run');
});

test('SF1 (real Chrome): a draft with a warning and a load-time error gets the error reported', { skip: CHROME && hasPuppeteer ? false : 'needs Chrome and puppeteer-core' }, async () => {
    const page = HTML(`${FAKE}<script>throw new Error('LOADBOOM');</script>`);
    const c = await fullChecks({ 'index.html': page }, { payHonest: true, chrome: CHROME });
    assert.equal(c.ok, false);
    assert.ok(c.problems.some(isHonestProblem));
    assert.ok(c.problems.some((p) => /LOADBOOM/.test(p)), 'the browser check ran on a draft that only had warnings');
});
