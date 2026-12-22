import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanPlanDraft, samePlan, shouldPlanChange, normalizeChangePlan, changeWithPlan, PLAN_LIMITS } from './planEdit.ts';

test('outline draft: trimmed, capped, empty items dropped', () => {
  assert.deepEqual(cleanPlanDraft({ summary: '  A shop. ', features: ['Menu', '  ', ' Orders  by  phone '], style: ' warm ' }), { summary: 'A shop.', features: ['Menu', 'Orders by phone'], style: 'warm' });
  assert.equal(cleanPlanDraft({ summary: ' ', features: ['', ' '], style: 'x' }), null);
  const big = cleanPlanDraft({ summary: 's'.repeat(999), features: Array(20).fill('f'.repeat(300)), style: '' })!;
  assert.equal(big.summary.length, PLAN_LIMITS.summary);
  assert.equal(big.features.length, PLAN_LIMITS.features);
  assert.ok(samePlan({ summary: 'a', features: ['b'], style: 'c' }, { summary: 'a', features: ['b'], style: 'c' }));
  assert.ok(!samePlan({ summary: 'a', features: ['b'], style: 'c' }, { summary: 'a', features: ['b', 'd'], style: 'c' }));
});

test('change plan: threshold, reply checks, appended steps fit the limit', () => {
  assert.equal(shouldPlanChange('make it blue'), false);
  assert.equal(shouldPlanChange('x'.repeat(161)), true);
  assert.deepEqual(normalizeChangePlan({ summary: 'Dark mode.', steps: ['Switch', '', 3, 'Remember'] }), { summary: 'Dark mode.', steps: ['Switch', 'Remember'] });
  assert.equal(normalizeChangePlan({ summary: 'x', steps: [] }), null);
  assert.equal(changeWithPlan('make it blue', ['Change the colours', ' '], 'Steps I approved:'), 'make it blue\n\nSteps I approved:\n- Change the colours');
  assert.equal(changeWithPlan('make it blue', [], 'Steps:'), 'make it blue');
  const long = changeWithPlan('w'.repeat(1900), ['a'.repeat(150), 'b'.repeat(150)], 'Steps:');
  assert.ok(long.length <= 2000);
  assert.ok(long.includes('- ' + 'a'.repeat(50)) || long === 'w'.repeat(1900));
  assert.equal(changeWithPlan('w'.repeat(1995), ['abc'], 'Steps I approved:'), 'w'.repeat(1995));
});
