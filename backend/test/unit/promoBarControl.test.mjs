import test from 'node:test';
import assert from 'node:assert/strict';
import { promoBarControlEnabled, parsePromoBarBody } from '../../lib/promoBarControl.js';

test('the control is off unless the switch holds an on-word', () => {
    assert.equal(promoBarControlEnabled({}), false);
    for (const v of ['', '0', 'false', 'off', 'no', 'maybe', ' ']) assert.equal(promoBarControlEnabled({ VIBEBUILD_PROMO_BAR_CONTROL: v }), false, JSON.stringify(v));
    for (const v of ['1', 'true', 'TRUE', 'on', ' yes ']) assert.equal(promoBarControlEnabled({ VIBEBUILD_PROMO_BAR_CONTROL: v }), true, JSON.stringify(v));
});

test('the body must carry a real boolean', () => {
    assert.deepEqual(parsePromoBarBody({ hidden: true }), { hidden: true });
    assert.deepEqual(parsePromoBarBody({ hidden: false }), { hidden: false });
    for (const b of [{}, undefined, null, { hidden: 'true' }, { hidden: 1 }, { hidden: null }]) assert.ok(parsePromoBarBody(b).error, JSON.stringify(b));
});
