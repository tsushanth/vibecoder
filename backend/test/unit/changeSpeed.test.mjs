import test from 'node:test';
import assert from 'node:assert/strict';
import { changeEffortMode, changeEffortFor, speedProps } from '../../lib/changeSpeed.js';

test('CHANGE_EFFORT modes', async () => {
    assert.equal(changeEffortMode({}), null);
    assert.deepEqual(changeEffortMode({ CHANGE_EFFORT: 'low' }), { effort: 'low', internalOnly: false });
    assert.deepEqual(changeEffortMode({ CHANGE_EFFORT: ' Internal:Medium ' }), { effort: 'medium', internalOnly: true });
    for (const v of ['high', 'internal:', 'internal:high', 'yes', '']) assert.equal(changeEffortMode({ CHANGE_EFFORT: v }), null, v);
    let asked = 0;
    const isInternal = async () => { asked++; return true; };
    assert.equal(await changeEffortFor({ env: {}, isInternal }), null);
    assert.equal(asked, 0, 'the account is not looked up when the switch is off');
    assert.equal(await changeEffortFor({ env: { CHANGE_EFFORT: 'low' }, isInternal }), 'low');
    assert.equal(asked, 0);
    assert.equal(await changeEffortFor({ env: { CHANGE_EFFORT: 'internal:low' }, isInternal }), 'low');
    assert.equal(await changeEffortFor({ env: { CHANGE_EFFORT: 'internal:low' }, isInternal: async () => false }), null);
    assert.equal(await changeEffortFor({ env: { CHANGE_EFFORT: 'internal:low' }, isInternal: async () => { throw new Error('db'); } }), null);
});

test('speedProps keeps known counts and codes only', () => {
    assert.deepEqual(speedProps(null), {});
    assert.deepEqual(speedProps({ calls: 1, modelMs: 12.6, edits: 'weird', effort: 'high', promptTokens: -1, note: 'x' }), { calls: 1, ms_model: 13 });
});
