import test from 'node:test';
import assert from 'node:assert/strict';
import { injectSdk, loadVibeSdk } from '../../lib/vibe.js';
import { filesForRun, fullChecks } from '../../lib/browsercheck.js';
import { usesAuthCode, withSdkFlags } from '../../lib/sdkflags.js';
import { installFake } from '../../lib/vibeFake.js';

const sdk = loadVibeSdk();
const page = (js) => ({ 'index.html': `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><script src="vibe.js"></script><title>t</title></head><body><!--${'x'.repeat(250)}--><input id="c"><button id="b">Verify</button><div id="o"></div><script>${js}</script></body></html>` });

test('the SDK an app ships with has the code calls only when switched on, or when the app already calls them', () => {
    assert.match(sdk, /requestCode/);
    const off = injectSdk(page('vibe.auth.user()'), { sdk, enabled: true })['vibe.js'];
    assert.doesNotMatch(off, /requestCode|verifyCode/);
    assert.equal(off, withSdkFlags(sdk));
    assert.equal(injectSdk(page('vibe.auth.user()'), { sdk, enabled: true, authCode: true })['vibe.js'], withSdkFlags(sdk, { authCode: true }));
    assert.match(withSdkFlags(sdk, { authCode: true }), /requestCode/);
    assert.equal(injectSdk(page('vibe.auth.requestCode("a@b.co")'), { sdk, enabled: true })['vibe.js'], withSdkFlags(sdk, { authCode: true }), 'a change never takes an app\'s sign-in away');
    assert.equal(usesAuthCode({ 'vibe.js': 'vibe.auth.verifyCode' }), false);
});

test('the browser check loads the same SDK', () => {
    assert.ok(filesForRun(page('vibe.auth.user()'), { vibe: true, authCode: true })['vibe.js'].includes('window.vibe.auth.requestCode'));
    assert.ok(!filesForRun(page('vibe.auth.user()'), { vibe: true })['vibe.js'].includes('window.vibe.auth.requestCode'));
});

test('the stand-in backend takes the code calls with the SDK\'s own input rules', async () => {
    const w = { vibe: {} };
    installFake(w);
    assert.deepEqual(await w.vibe.auth.requestCode('a@b.co'), { ok: true });
    await assert.rejects(w.vibe.auth.requestCode(' '), { code: 'bad_request' });
    await assert.rejects(w.vibe.auth.verifyCode('a@b.co', 'Test'), { code: 'invalid_code' });
    assert.equal((await w.vibe.auth.verifyCode('a@b.co', '123 456')).email, 'check@example.test');
});

const CHROME = process.env.CHROME_PATH;
test('in a real browser a guarded code sign-in screen passes, an unguarded one is reported', { skip: !CHROME }, async () => {
    const good = page('b.onclick=function(){ vibe.auth.verifyCode("a@b.co", c.value).then(function(u){ o.textContent=u.email; }).catch(function(){ o.textContent="That code did not work"; }); };');
    assert.deepEqual((await fullChecks(good, { vibe: true, authCode: true, chrome: CHROME })).problems, []);
    const bad = page('b.onclick=function(){ vibe.auth.verifyCode("a@b.co", c.value).then(function(u){ o.textContent=u.email; }); };');
    assert.equal((await fullChecks(bad, { vibe: true, authCode: true, chrome: CHROME })).ok, false);
});
