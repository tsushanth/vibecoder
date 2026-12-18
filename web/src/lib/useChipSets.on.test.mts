// Flag ON: the same fake-browser harness does see the arm id being kept (this is what makes the flag-off test able to fail: a harness that
// never recorded anything would pass it for the wrong reason).
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.NEXT_PUBLIC_LANGUAGE_FIRST = 'true';
const { installBrowser, callAsClient } = await import('./testing/browserFake.mts');
const { useLandingChips } = await import('./useChipSets.ts');
const { ANON_ID_KEY } = await import('./landingArm.ts');

test('flag on: useLandingChips keeps one 16-hex id in localStorage only, and decides an arm and the sets', () => {
  const b = installBrowser(['en-US']);
  try {
    const r = callAsClient(() => useLandingChips('en'));
    assert.match(b.local.get(ANON_ID_KEY) ?? '', /^[0-9a-f]{16}$/);
    assert.equal(b.local.size, 1);
    assert.equal(b.session.size, 0);
    assert.equal(r.ready, true);
    assert.ok(r.sets.length > 0);
    assert.ok(r.arm === 'chips' || r.arm === 'control');
    assert.deepEqual(b.network, []);
    const again = callAsClient(() => useLandingChips('en'));
    assert.equal(again.arm, r.arm, 'same id, same arm');
  } finally { b.restore(); }
});
