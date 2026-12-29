import test from 'node:test';
import assert from 'node:assert/strict';
import { changeEffortMode, changeEffortFor, changeSpeedFields, editRepairsMode, speedProps } from '../../lib/changeSpeed.js';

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

test('CHANGE_EDIT_REPAIRS and the combined fields; the account is looked up at most once', async () => {
    assert.equal(editRepairsMode({}), null);
    assert.deepEqual(editRepairsMode({ CHANGE_EDIT_REPAIRS: 'on' }), { internalOnly: false });
    assert.deepEqual(editRepairsMode({ CHANGE_EDIT_REPAIRS: 'internal' }), { internalOnly: true });
    assert.equal(editRepairsMode({ CHANGE_EDIT_REPAIRS: 'true' }), null);
    let asked = 0; const isInternal = async () => { asked++; return true; };
    assert.deepEqual(await changeSpeedFields({ env: {}, isInternal }), {}); assert.equal(asked, 0);
    assert.deepEqual(await changeSpeedFields({ env: { CHANGE_EFFORT: 'internal:low', CHANGE_EDIT_REPAIRS: 'internal' }, isInternal }), { effort: 'low', editRepairs: true });
    assert.equal(asked, 1);
    assert.deepEqual(await changeSpeedFields({ env: { CHANGE_EDIT_REPAIRS: 'internal' }, isInternal: async () => false }), {});
    assert.deepEqual(speedProps({ editRepairs: true }), { edit_repairs: true });
});
