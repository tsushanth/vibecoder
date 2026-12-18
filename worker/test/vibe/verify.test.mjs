import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { vibeProblems, VIBE_RULES, VIBE_VERIFY_RULES, withVibeRules, usesVibe, usesBackendSdk, injectSdk, loadVibeSdk, loadVibeVerifySdk } from '../../lib/vibe.js';
import { verifyProblems } from '../../lib/verifycheck.js';
import { staticChecks } from '../../lib/checks.js';
import { installFake, FAKE_SCRIPT } from '../../lib/vibeFake.js';
import { filesForRun } from '../../lib/browsercheck.js';
import { withSdkFlags } from '../../lib/sdkflags.js';

const page = (js, head = '<script src="vibe.js"></script>') => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width">${head}</head><body><!--${'x'.repeat(250)}--><button onclick="go()">Go</button><script>${js}</script></body></html>`;
const AUTH = 'vibe.auth.ready.then(function(){ return vibe.auth.user(); });';
const CATCH = '.catch(function (e) { show(e.status); })';
const EMAIL = `vibe.verify.email(addr)${'.then(function (r) { if (r.verdict === "unknown") { ok(); } show(r.verdict); })'}${CATCH};`;
const FIND = `vibe.verify.find({ business: name, country: "NZ" })${'.then(function (r) { if (r.verdict === "unknown") { ok(); } show(r.address); })'}${CATCH};`;
const app = (js) => ({ 'index.html': page(js) });
const ON = { enabled: true, verify: true };
// the "unknown" branch requirement has its own test; the others judge one problem at a time
const one = (files, re) => { const p = vibeProblems(files, ON).filter((m) => /never handles the verdict/.test(re.source) || !/never handles the verdict/.test(m)); assert.equal(p.length, 1, p.join(' | ')); assert.match(p[0], re); return p[0]; };

// "main" is the main this checkout branched from (merge-base with origin/main), not today's tip: other changes to vibe.js
// that reach main later must not fail every branch that has not merged them yet (CI reruns fetch a newer origin/main).
const MAIN_VIBE_JS = (() => { try {
    const git = (args) => execFileSync('git', args, { cwd: fileURLToPath(new URL('../../../', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 10_000_000 });
    return git(['show', `${git(['merge-base', 'HEAD', 'origin/main']).trim()}:worker/lib/vibe.js`]);
} catch { return null; } })();
// The vibe.pay lines are rewritten on purpose (honest payments: confirm instead of the address bar, Connect wording), so main's pay lines
// are swapped for this branch's before comparing, and so is the error line (it names ai_limit_reached since the per-maker AI budget);
// every other line must still be byte-identical.
const PAY_LINE = /^- (?:Every call can fail\. Always catch errors|After paying, the buyer returns|The owner (?:must add Stripe keys|connects their Stripe account)|A pay catalog without any|If the app uses vibe\.pay: call vibeTrack)[^\n]*$/gm;
const payLines = (s) => s.match(PAY_LINE) || [];
const mainRules = () => {
    const m = /export const VIBE_RULES = `([\s\S]*?)\n`;\n/.exec(MAIN_VIBE_JS);
    const main = new Function(`return \`${m[1]}\n\``)();
    const mine = payLines(VIBE_RULES);
    assert.equal(payLines(main).length, mine.length, 'the same pay lines exist on main');
    let i = 0;
    return main.replace(PAY_LINE, () => mine[i++]);
};

test('FLAG OFF (the default): the rules are byte-identical to the ones on main (compared with main\'s own file, not this branch\'s text)', (t) => {
    if (!MAIN_VIBE_JS) return t.skip('origin/main is not available in this checkout');
    assert.equal(VIBE_RULES, mainRules());
    assert.equal(withVibeRules('R', true, { track: false }), `R\n${mainRules()}`);
    assert.equal(withVibeRules('R', true, { verify: false, track: false }), `R\n${mainRules()}`);
    assert.equal(withVibeRules('R', false, { verify: true, track: false }), 'R', 'verify rules never appear without the proxy');
    assert.equal(VIBE_RULES.includes('vibe.verify'), false);
});

test('S-8 FLAG OFF: an app that merely contains the text "vibe.verify" is judged exactly like one without it (no new problem, no SDK injected for it)', () => {
    const plainApp = app('var note = "docs";');
    const textApp = app('var note = "docs about vibe.verify.email(addr)";');
    assert.deepEqual(vibeProblems(textApp, { enabled: true }), vibeProblems(plainApp, { enabled: true }));
    assert.deepEqual(vibeProblems(textApp, { enabled: true, verify: false }), []);
    assert.equal(staticChecks(textApp, { vibe: true }).ok, staticChecks(plainApp, { vibe: true }).ok);
    assert.equal(usesVibe(textApp), false); assert.equal(usesBackendSdk(textApp), false);
    // an app that really calls it with the flag off is not flagged either (same as today: the flag decides what the generator is taught)
    assert.deepEqual(vibeProblems(app(EMAIL), { enabled: true }), []);
});

test('M-4 FLAG OFF: every new build ships exactly the plain vibe.js, whatever the app contains', () => {
    const sdk = withSdkFlags(loadVibeSdk());
    for (const html of [app('vibe.ai.ask("x")'), app(EMAIL), app('var s = "vibe.verify";'), app(`${AUTH}${FIND}`)]) {
        const out = injectSdk(html, { sdk, enabled: true });
        if (out['vibe.js'] !== undefined) assert.equal(out['vibe.js'], sdk, 'byte-identical to the plain SDK');
        const withNullVerify = injectSdk(html, { sdk, enabled: true, verifySdk: null });
        assert.deepEqual(withNullVerify, out);
    }
    assert.equal(injectSdk(app(EMAIL), { sdk, enabled: true })['vibe.js'], undefined, 'an app that only uses vibe.verify gets no SDK at all while the flag is off');
});

test('M-4 FLAG ON: the verify client is appended to vibe.js only for apps that use vibe.verify; every other app still gets the plain vibe.js', () => {
    const sdk = withSdkFlags(loadVibeSdk()); const verifySdk = loadVibeVerifySdk();
    assert.ok(verifySdk && verifySdk.includes('vibe.verify') === false || verifySdk.includes('v.verify = {'));
    assert.equal(injectSdk(app('vibe.ai.ask("x")'), { sdk, enabled: true, verifySdk })['vibe.js'], sdk);
    assert.equal(injectSdk(app('var s = "vibe.verify";'), { sdk, enabled: true, verifySdk })['vibe.js'], `${sdk}\n${verifySdk}`, 'text counts as use once the flag is on');
    assert.equal(injectSdk(app(EMAIL), { sdk, enabled: true, verifySdk })['vibe.js'], `${sdk}\n${verifySdk}`);
    assert.equal(injectSdk(app(`vibe.ai.ask("x");${EMAIL}`), { sdk, enabled: true, verifySdk })['vibe.js'], `${sdk}\n${verifySdk}`);
    assert.equal(injectSdk(app(EMAIL), { sdk, enabled: false, verifySdk })['vibe.js'], undefined, 'never without the proxy');
    assert.equal(injectSdk({ 'index.html': page(EMAIL), 'vibe.js': 'model written' }, { sdk, enabled: true, verifySdk })['vibe.js'], `${sdk}\n${verifySdk}`, 'a model-written vibe.js is replaced');
});

test('FLAG ON: the rules carry the verify section with the abuse limits spelled out', () => {
    const r = withVibeRules('R', true, { verify: true, track: false });
    assert.ok(r.startsWith(`R\n${VIBE_RULES}`) && r.endsWith(VIBE_VERIFY_RULES));
    for (const must of ['vibe.verify.email(address)', 'vibe.verify.find({ business, country, website })', '"ok"', '"risky"', '"invalid"', '"unknown"', 'NEVER returns a person', 'never guesses', 'One business at a time', 'Never call find in a loop', 'no bulk call', 'creator_not_verified', 'verify_monthly_quota', 'find_monthly_quota', 'vibe.auth', 'ALWAYS let the person continue', 'RESOLVE', 'creator_not_verified']) assert.ok(VIBE_VERIFY_RULES.includes(must), must);
    assert.equal(/\$|price|charge|paid|upgrade/i.test(VIBE_VERIFY_RULES), false, 'no pricing or charging language');
    assert.equal(new RegExp(['vendor', 'million' + 'verifier', 'ex' + 'a\\b'].join('|'), 'i').test(VIBE_VERIFY_RULES), false, 'no provider names in what apps are taught');
});

test('FLAG ON: correct usage passes, and staticChecks agrees', () => {
    assert.deepEqual(vibeProblems(app(`${EMAIL}`), { enabled: true, verify: true }), []);
    assert.deepEqual(vibeProblems(app(`${EMAIL}`), ON), []);
    assert.deepEqual(vibeProblems(app(`${AUTH}${FIND}`), ON), []);
    assert.deepEqual(vibeProblems(app(`${AUTH}${FIND}${EMAIL}vibe.verify.report({ address: a, outcome: "bounced" })${CATCH};`), ON), []);
    assert.equal(staticChecks(app(`${AUTH}${FIND}`), { vibe: true, verify: true }).ok, true);
    assert.equal(usesVibe(app(EMAIL), { verify: true }), true); assert.equal(usesBackendSdk(app(EMAIL), { verify: true }), true);
});

test('only email, find and report exist: bulk, list, export and per-person calls are problems', () => {
    for (const m of ['bulk', 'batch', 'list', 'export', 'findPerson', 'enrich', 'search']) {
        const msg = one(app(`${AUTH}vibe.verify.${m}(x)${CATCH};${FIND}`), /does not exist/);
        assert.match(msg, new RegExp(`vibe\\.verify\\.${m}`)); assert.match(msg, /no bulk/);
    }
    one(app(`${AUTH}vibe.verify(x)${CATCH}`), /object, not a function/);
});

test('find: general business addresses only: any key besides business, country, website is a problem (person names, emails, roles, counts)', () => {
    for (const k of ['name', 'person', 'firstName', 'lastName', 'email', 'role', 'title', 'limit', 'list', 'domain']) {
        const msg = one(app(`${AUTH}vibe.verify.find({ business: b, country: "NZ", ${k}: x })${CATCH}`), /only business, country and website/);
        assert.match(msg, new RegExp(`"${k}"`)); assert.match(msg, /never a person/);
    }
    one(app(`${AUTH}vibe.verify.find({ country: "NZ" })${CATCH}`), /needs business/);
    one(app(`${AUTH}vibe.verify.find({ business: b })${CATCH}`), /needs country/);
    assert.deepEqual(vibeProblems(app(`${AUTH}vibe.verify.find({ "business": b, 'country': c, website: w })${CATCH};var u="unknown";`), ON), []);
    assert.deepEqual(vibeProblems(app(`${AUTH}vibe.verify.find(opts)${CATCH};var u="unknown";`), ON), [], 'a non-literal argument cannot be judged');
});

test('find needs vibe.auth (a signed-in person); email does not', () => {
    one(app(`${FIND}`), /find only works for a signed-in user.*vibe\.auth/);
    assert.deepEqual(vibeProblems({ 'index.html': page(FIND), 'app.js': AUTH }, ON), []);
    one({ 'index.html': page(FIND), 'vibe.js': 'vibe.auth = 1;' }, /vibe\.auth/);   // a model-written vibe.js does not count
});

test('report takes only address and outcome', () => {
    one(app(`vibe.verify.report({ address: a, outcome: "bounced", reason: "x" })${CATCH}`), /only address and outcome/);
});

test('an app that never handles errors is a problem (a 429 must not break it), and so is one that never handles the verdict "unknown"', () => {
    const msg = (js) => vibeProblems(app(js), ON);
    assert.match(msg(`${AUTH}vibe.verify.find({ business: b, country: c }).then(function (r) { if (r.verdict === "unknown") { ok(); } });`).join('|'), /never handles errors/);
    assert.match(msg(`${AUTH}vibe.verify.find({ business: b, country: c }).then(show)${CATCH};`).join('|'), /never handles the verdict "unknown"/);
    assert.deepEqual(msg(`${AUTH}try { var r = await vibe.verify.email(a); if (r.verdict === 'unknown') { ok(); } } catch (e) { show(e.status); }`), []);
    assert.equal(msg(`vibe.verify.email(a)`).length, 2, 'both problems are reported');
});

test('verifyProblems on its own, with no verify usage, is empty', () => {
    assert.deepEqual(verifyProblems(app('vibe.ai.ask("x")')), []);
    assert.deepEqual(verifyProblems({}), []);
});

// ---- the headless-check fake
const fresh = () => { const w = { vibe: { api() {}, ai: {} }, location: { assign() { throw new Error('never navigate'); }, href: 'x' } }; installFake(w); return w; };
const rejects = async (p, status, code) => { try { await p; } catch (e) { assert.ok(/^vibe/.test(e.message)); assert.equal(e.status, status); assert.equal(e.code, code); return; } assert.fail('expected a rejection'); };

test('fake verify: canned verdicts for both branches, find needs sign-in, same input rules as the SDK, no network', async () => {
    const w = fresh(); const v = w.vibe.verify;
    assert.deepEqual(Object.keys(v), ['email', 'find', 'report']);
    assert.deepEqual(await v.email('a@example.test'), { verdict: 'ok', reason: 'deliverable' });
    assert.deepEqual(await v.email('risky1@example.test'), { verdict: 'risky', reason: 'catch_all' });
    assert.deepEqual(await v.email('invalid1@example.test'), { verdict: 'invalid', reason: 'mailbox_not_found' });
    assert.deepEqual(await v.email('nope'), { verdict: 'invalid', reason: 'bad_syntax' });
    for (const bad of [undefined, '', '  ', 5]) await rejects(v.email(bad), 0, 'bad_request');
    const r = await v.find({ business: 'Acme', country: 'NZ' });
    assert.deepEqual(Object.keys(r), ['address', 'source_url', 'verdict', 'reason']); assert.match(r.address, /@/);
    for (const bad of [undefined, {}, { business: 'A' }, { business: 'A', country: '' }, { business: 'A', country: 'NZ', website: 5 }]) await rejects(v.find(bad), 0, 'bad_request');
    assert.deepEqual(await v.report({ address: 'a@example.test', outcome: 'bounced' }), { ok: true });
    await rejects(v.report({ address: 'a@example.test' }), 0, 'bad_request');
    await w.vibe.auth.signOut();
    await rejects(v.find({ business: 'Acme', country: 'NZ' }), 401, 'unauthorized');
    assert.equal((await v.email('a@example.test')).verdict, 'ok');            // email works signed out
});

test('the browser check installs the fake for apps that only use vibe.verify', () => {
    const w = {}; new Function('window', FAKE_SCRIPT)(w); assert.equal(typeof w.vibe.verify.email, 'function');
    const out = filesForRun({ 'index.html': '<script src="vibe.js"></script>vibe.verify.email("a@example.test")' }, { vibe: true, verify: true, sdk: '/*sdk*/', verifySdk: '/*verify*/' });
    assert.equal(out['vibe.js'], '/*sdk*/\n/*verify*/' + FAKE_SCRIPT);
    assert.equal(filesForRun({ 'index.html': '<script src="vibe.js"></script>vibe.verify.email("a@example.test")' }, { vibe: true, sdk: '/*sdk*/' })['vibe.js'], undefined, 'flag off: nothing is injected');
});
