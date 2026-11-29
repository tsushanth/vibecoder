import test from 'node:test';
import assert from 'node:assert/strict';
import { vibeProblems, VIBE_RULES, VIBE_VERIFY_RULES, withVibeRules, usesVibe, usesBackendSdk } from '../../lib/vibe.js';
import { verifyProblems, VERIFY_ON_REASON } from '../../lib/verifycheck.js';
import { staticChecks } from '../../lib/checks.js';
import { installFake, FAKE_SCRIPT } from '../../lib/vibeFake.js';
import { filesForRun } from '../../lib/browsercheck.js';

const page = (js, head = '<script src="vibe.js"></script>') => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width">${head}</head><body><!--${'x'.repeat(250)}--><button onclick="go()">Go</button><script>${js}</script></body></html>`;
const AUTH = 'vibe.auth.ready.then(function(){ return vibe.auth.user(); });';
const CATCH = '.catch(function (e) { show(e.status); })';
const EMAIL = `vibe.verify.email(addr)${'.then(function (r) { show(r.verdict); })'}${CATCH};`;
const FIND = `vibe.verify.find({ business: name, country: "NZ" })${'.then(function (r) { show(r.address); })'}${CATCH};`;
const app = (js) => ({ 'index.html': page(js) });
const ON = { enabled: true, verify: true };
const one = (files, re) => { const p = vibeProblems(files, ON); assert.equal(p.length, 1, p.join(' | ')); assert.match(p[0], re); return p[0]; };

test('FLAG OFF (the default): the rules are unchanged byte for byte and an app that calls vibe.verify is told to remove it', () => {
    assert.equal(withVibeRules('R', true), `R\n${VIBE_RULES}`);
    assert.equal(withVibeRules('R', true, { verify: false }), `R\n${VIBE_RULES}`);
    assert.equal(withVibeRules('R', false, { verify: true }), 'R', 'verify rules never appear without the proxy');
    assert.equal(VIBE_RULES.includes('vibe.verify'), false, 'the main rules do not mention verify');
    assert.deepEqual(vibeProblems(app(`${EMAIL}`), { enabled: true }), [VERIFY_ON_REASON]);
    assert.deepEqual(vibeProblems(app(`${EMAIL}`), { enabled: true, verify: false }), [VERIFY_ON_REASON]);
    assert.match(vibeProblems(app(`${EMAIL}`), { enabled: false })[0], /not available here/);                 // proxy off: the existing message wins
    assert.deepEqual(vibeProblems(app('var x = 1;'), { enabled: true }), []);                                // apps that do not use it are untouched
    assert.equal(staticChecks(app(`${EMAIL}`), { vibe: true }).ok, false);
});

test('FLAG ON: the rules carry the verify section with the abuse limits spelled out', () => {
    const r = withVibeRules('R', true, { verify: true });
    assert.ok(r.startsWith(`R\n${VIBE_RULES}`) && r.endsWith(VIBE_VERIFY_RULES));
    for (const must of ['vibe.verify.email(address)', 'vibe.verify.find({ business, country, website })', '"ok"', '"risky"', '"invalid"', '"unknown"', 'NEVER returns a person', 'never guesses', 'One business at a time', 'Never call find in a loop', 'no bulk call', 'creator_not_verified', 'verify_monthly_quota', 'find_monthly_quota', 'vibe.auth', 'always let the person continue'.replace('always', 'ALWAYS')]) assert.ok(VIBE_VERIFY_RULES.includes(must), must);
    assert.equal(/\$|price|charge|paid|upgrade/i.test(VIBE_VERIFY_RULES), false, 'no pricing or charging language');
    assert.equal(/vendor|millionverifier|exa\b/i.test(VIBE_VERIFY_RULES), false, 'no provider names in what apps are taught');
});

test('FLAG ON: correct usage passes, and staticChecks agrees', () => {
    assert.deepEqual(vibeProblems(app(`${EMAIL}`), ON), []);
    assert.deepEqual(vibeProblems(app(`${AUTH}${FIND}`), ON), []);
    assert.deepEqual(vibeProblems(app(`${AUTH}${FIND}${EMAIL}vibe.verify.report({ address: a, outcome: "bounced" })${CATCH};`), ON), []);
    assert.equal(staticChecks(app(`${AUTH}${FIND}`), { vibe: true, verify: true }).ok, true);
    assert.equal(usesVibe(app(EMAIL)), true); assert.equal(usesBackendSdk(app(EMAIL)), true);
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
    assert.deepEqual(vibeProblems(app(`${AUTH}vibe.verify.find({ "business": b, 'country': c, website: w })${CATCH}`), ON), []);
    assert.deepEqual(vibeProblems(app(`${AUTH}vibe.verify.find(opts)${CATCH}`), ON), [], 'a non-literal argument cannot be judged');
});

test('find needs vibe.auth (a signed-in person); email does not', () => {
    one(app(`${FIND}`), /find only works for a signed-in user.*vibe\.auth/);
    assert.deepEqual(vibeProblems({ 'index.html': page(FIND), 'app.js': AUTH }, ON), []);
    one({ 'index.html': page(FIND), 'vibe.js': 'vibe.auth = 1;' }, /vibe\.auth/);   // a model-written vibe.js does not count
});

test('report takes only address and outcome', () => {
    one(app(`vibe.verify.report({ address: a, outcome: "bounced", reason: "x" })${CATCH}`), /only address and outcome/);
});

test('an app that never handles errors is a problem (a 429 or 403 must not break it)', () => {
    one(app(`${AUTH}vibe.verify.find({ business: b, country: c }).then(show);`), /never handles errors/);
    assert.deepEqual(vibeProblems(app(`${AUTH}try { await vibe.verify.email(a); } catch (e) { show(e.status); }`), ON), []);
});

test('verifyProblems on its own, with no verify usage, is empty whatever the flag', () => {
    assert.deepEqual(verifyProblems(app('vibe.ai.ask("x")'), { verify: true }), []);
    assert.deepEqual(verifyProblems(app('vibe.ai.ask("x")'), { verify: false }), []);
    assert.deepEqual(verifyProblems({}, {}), []);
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
    const out = filesForRun({ 'index.html': '<script src="vibe.js"></script>vibe.verify.email("a@example.test")' }, { vibe: true, sdk: '/*sdk*/' });
    assert.equal(out['vibe.js'], '/*sdk*/' + FAKE_SCRIPT);
});
