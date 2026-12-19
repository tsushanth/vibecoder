import test from 'node:test';
import assert from 'node:assert/strict';
import { onceRefund, refundsFailedChange } from '../../lib/allowanceRefund.js';

test('onceRefund gives back at most once, also when called at the same time', async () => {
    let n = 0;
    const refund = onceRefund(async () => { n += 1; await new Promise((r) => setTimeout(r, 5)); });
    assert.equal(refund.given(), false);
    await Promise.all([refund(), refund(), refund()]);
    await refund();
    assert.equal(n, 1);
    assert.equal(refund.given(), true);
});
test('onceRefund: a give-back that throws is not retried and does not throw', async () => {
    let n = 0;
    const o = console.warn; console.warn = () => {};
    try {
        const refund = onceRefund(async () => { n += 1; throw new Error('db down'); });
        assert.equal(await refund(), false);
        assert.equal(await refund(), false);
    } finally { console.warn = o; }
    assert.equal(n, 1);
});
test('refundsFailedChange: only a worker-reported failure that says nothing was committed', () => {
    assert.equal(refundsFailedChange({ workerError: 'x', workerCommitted: false }), true);
    assert.equal(refundsFailedChange({ workerError: 'x', workerCommitted: true }), false);
    assert.equal(refundsFailedChange({ workerError: 'x' }), false);
    assert.equal(refundsFailedChange({ workerCommitted: false }), false);
    assert.equal(refundsFailedChange(null), false);
});
