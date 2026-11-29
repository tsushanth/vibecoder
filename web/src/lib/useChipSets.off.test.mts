// Flag OFF (NEXT_PUBLIC_LANGUAGE_FIRST unset): the landing page's chip hook leaves the visitor's browser exactly as it found it. It once
// wrote a random id (vb_lf_id) to localStorage on every landing visit; the golden-markup tests cannot see that (a server render never reads
// the browser), so this test runs the hook as a client render does, against a recording fake browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowser, callAsClient } from './testing/browserFake.mts';
import { useLandingChips, useChipSets } from './useChipSets.ts';
import { ANON_ID_KEY } from './landingArm.ts';

test('flag off: the build-time flag is not set in this process', () => {
  assert.equal(process.env.NEXT_PUBLIC_LANGUAGE_FIRST, undefined);
});

for (const langs of [['en-US'], ['en-IN', 'hi'], ['ar-EG'], []]) {
  test(`flag off: useLandingChips writes nothing and sends nothing (browser languages ${JSON.stringify(langs)})`, () => {
    const b = installBrowser(langs);
    try {
      const r = callAsClient(() => useLandingChips('en'));
      assert.deepEqual([...b.local], [], 'localStorage stays empty');
      assert.deepEqual([...b.session], [], 'sessionStorage stays empty');
      assert.equal(b.local.has(ANON_ID_KEY), false, 'no vb_lf_id');
      assert.deepEqual(b.storageCalls.filter((c) => !c.includes('.getItem:')), [], 'no storage write or removal');
      assert.deepEqual(b.analytics, [], 'no analytics event');
      assert.deepEqual(b.network, [], 'no network attempt');
      // and nothing is decided: no chip sets, not ready, and no arm that could be sent with a build
      assert.equal(r.ready, false);
      assert.deepEqual(r.sets, []);
      assert.equal(r.arm, 'control');
    } finally { b.restore(); }
  });
}

test('flag off: useLandingChips does not even read the arm id from storage', () => {
  const b = installBrowser(['en-US']);
  try {
    callAsClient(() => useLandingChips('en'));
    assert.deepEqual(b.storageCalls, []);
  } finally { b.restore(); }
});

test('flag off: useChipSets (the Create page) touches no storage and sends nothing', () => {
  const b = installBrowser(['es-MX']);
  try {
    const r = callAsClient(() => useChipSets('en'));
    assert.deepEqual(b.storageCalls, []);
    assert.deepEqual([b.analytics, b.network], [[], []]);
    assert.deepEqual(r, { ready: false, sets: [] });
  } finally { b.restore(); }
});
