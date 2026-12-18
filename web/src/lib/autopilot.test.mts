import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAutopilotStatus, parseProposal, resultLine, shouldPoll, errorKey } from './autopilot.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const P = { id: ID, goal: 'visitors', status: 'measured', change_text: 'Make the first screen clearer', reason: 'Most visitors leave in seconds.', risk: 'layout', created_at: '2026-12-21T09:00:00Z', made_at: '2026-12-21T10:00:00Z', before_value: 30, before_visitors: 30, after_value: 45, after_visitors: 45, verdict: 'early', change_percent: 50, can_undo: true };

test('status: off for this person -> available false; junk -> null', () => {
  assert.deepEqual(parseAutopilotStatus({ available: false }), { available: false });
  assert.equal(parseAutopilotStatus('x'), null);
  assert.equal(parseAutopilotStatus({}), null);
});

test('status: goals filtered, now numbers, current and history parsed, bad proposals dropped', () => {
  const s = parseAutopilotStatus({ available: true, enabled: true, goal: 'returning', goals: ['visitors', 'bogus', 'returning'], published: true, now: { visitors: 7 }, current: { ...P, status: 'making' }, history: [P, { id: 'nope' }] });
  assert.ok(s && s.available);
  if (!s || !s.available) return;
  assert.deepEqual(s.goals, ['visitors', 'returning']);
  assert.equal(s.now.visitors, 7);
  assert.equal(s.now.signups, 0);
  assert.equal(s.current?.status, 'making');
  assert.equal(s.history.length, 1);
  assert.equal(shouldPoll(s), true);
  assert.equal(shouldPoll({ ...s, current: null }), false);
});

test('result line: early and clear show the percentage; too few visitors never does; made shows the date results come', () => {
  const p = parseProposal(P)!;
  assert.deepEqual(resultLine(p), { key: 'early', values: { before: 30, after: 45, percent: '+50%' } });
  const few = parseProposal({ ...P, verdict: 'too_few', change_percent: 200 })!;
  assert.equal(few.changePercent, null);
  assert.deepEqual(resultLine(few), { key: 'tooFew', values: { before: 30, after: 45 } });
  const down = parseProposal({ ...P, verdict: 'clear', change_percent: -12 })!;
  assert.equal(resultLine(down).values.percent, '-12%');
  const made = parseProposal({ ...P, status: 'made', verdict: null, measure_on: '2026-12-29' })!;
  assert.deepEqual(resultLine(made), { key: 'pending', values: { date: '2026-12-29' } });
  assert.equal(resultLine(parseProposal({ ...P, status: 'skipped', verdict: null })!).key, 'none');
});

test('error keys: known codes keep their own words, anything else is generic', () => {
  assert.equal(errorKey('later_changes'), 'later_changes');
  assert.equal(errorKey('server_error'), 'generic');
  assert.equal(errorKey(undefined), 'generic');
});
