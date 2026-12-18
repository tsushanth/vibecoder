import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOpenQuestions, answerPlan, withStatus } from './openQuestions.ts';

const WA = { id: 'shop.whatsapp_number', status: 'open', question: '¿A qué número?', options: [{ id: 'sample', label: 'Número de ejemplo', result: 'r', recommended: true }, { id: 'copy', label: 'Copiar', result: 'r2', recommended: false }], free: 'Escribe tu número', usingNow: 'Número de ejemplo' };

test('parseOpenQuestions keeps usable questions and drops the rest', () => {
  assert.deepEqual(parseOpenQuestions(null), []);
  const list = parseOpenQuestions([WA, { id: 'x' }, { ...WA, id: 'a.b', status: 'weird' }, { ...WA, id: 'one.option', options: [WA.options[0]], free: null }]);
  assert.equal(list.length, 1);
  assert.equal(list[0].usingNow, 'Número de ejemplo');
  assert.equal(parseOpenQuestions([WA, WA, WA, WA]).length, 3);
});

test('answerPlan: the recommended option keeps; another option or words make a change', () => {
  const [q] = parseOpenQuestions([WA]);
  assert.deepEqual(answerPlan(q, { option: 'sample' }), { keep: true });
  assert.deepEqual(answerPlan(q, { option: 'copy' }), { change: { questionId: 'shop.whatsapp_number', option: 'copy', label: 'Copiar' } });
  assert.deepEqual(answerPlan(q, { text: ' +34 600 ' }), { change: { questionId: 'shop.whatsapp_number', text: '+34 600', label: '+34 600' } });
  assert.equal(answerPlan(q, { text: '  ' }), null);
  assert.equal(answerPlan(q, { option: 'nope' }), null);
  assert.equal(answerPlan({ ...q, free: null }, { text: 'x' }), null);
  assert.equal(withStatus([q], q.id, 'kept')[0].status, 'kept');
});
