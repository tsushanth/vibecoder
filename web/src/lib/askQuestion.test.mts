import test from 'node:test';
import assert from 'node:assert/strict';
import { followBuild, parseQuestion } from './askQuestion.ts';

const Q = { question: 'Which?', options: [{ label: 'A', result: 'a' }, { label: 'B' }], round: 2 };

test('parseQuestion accepts 2 to 4 options and refuses anything unusable', () => {
  assert.deepEqual(parseQuestion(Q), { question: 'Which?', options: [{ label: 'A', result: 'a' }, { label: 'B', result: '' }], round: 2 });
  assert.equal(parseQuestion({ ...Q, options: Array.from({ length: 7 }, (_, i) => ({ label: `o${i}` })) })?.options.length, 4);
  for (const bad of [null, 'x', {}, { question: 'q', options: [{ label: 'one' }] }, { question: '', options: Q.options }]) assert.equal(parseQuestion(bad), null);
});

const follow = (answers: Array<Record<string, unknown> | Error>, stopped = () => false) => {
  let i = 0;
  const seen: string[] = [];
  return followBuild({
    read: async () => { const a = answers[Math.min(i++, answers.length - 1)]; if (a instanceof Error) throw a; return a; },
    onProgress: (p) => seen.push(String(p.phase)), stopped, sleep: async () => {}, maxPolls: 10,
  }).then((end) => ({ end, seen }));
};

test('followBuild reports progress and ends on ready, failed or a new question; a failed read is retried', async () => {
  const ready = await follow([{ status: 'building', phase: 'generate' }, new Error('offline'), { status: 'ready' }]);
  assert.deepEqual(ready, { end: { kind: 'ready' }, seen: ['generate'] });
  assert.deepEqual((await follow([{ status: 'failed', error: 'nope' }])).end, { kind: 'failed', error: 'nope' });
  assert.equal((await follow([{ status: 'question', question: Q }])).end.kind, 'question');
  assert.equal((await follow([{ status: 'building' }])).end.kind, 'timeout');
  assert.equal((await follow([{ status: 'ready' }], () => true)).end.kind, 'stopped');
});
