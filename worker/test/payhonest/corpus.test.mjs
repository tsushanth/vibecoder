// The honest-payments corpus (corpus.mjs): ordinary apps stay clean, every fake payment flow keeps exactly its findings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { payHonestProblems, findingIds } from '../../lib/payhonest.js';
import { BENIGN, FLOWS, EXPECTED } from './corpus.mjs';

const found = ([html, known]) => findingIds(payHonestProblems({ 'index.html': html }, { enabled: true, knownText: known }));

test('every ordinary app in the corpus passes untouched (trackers, games, explainers, cash on delivery, real Stripe shops, help pages)', () => {
    const fired = Object.entries(BENIGN).map(([n, v]) => [n, found(v)]).filter(([, ids]) => ids.length);
    assert.deepEqual(fired, []);
    assert.ok(Object.keys(BENIGN).length >= 35);
});

test('every fake payment flow keeps exactly the findings it had before the checks were narrowed', () => {
    assert.deepEqual(Object.keys(FLOWS).sort(), Object.keys(EXPECTED).sort());
    for (const [n, v] of Object.entries(FLOWS)) assert.deepEqual(found(v), EXPECTED[n], n);
});

test('each narrowing has a true positive right next to it that still fires', () => {
    const must = { PH03: ['timerCard', 'timerOrderPaid', 'timerPagoPix', 'fakePixModal'], PH04: ['randomCard', 'randomPix', 'randomUsd'], PH05: ['billWithPix', 'billWithCardField', 'billWithCheckoutWords', 'shopOrderPaid', 'cartPaid', 'timerOrderPaid'], PH06: ['cvvName', 'cvvId', 'cvvPlaceholder', 'cvcAria', 'cardNumberNote', 'cardAutocomplete'] };
    for (const [id, names] of Object.entries(must)) for (const n of names) assert.ok(found(FLOWS[n]).includes(id), `${id} on ${n}`);
});
