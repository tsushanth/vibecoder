import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSteps, readStage, readStageText } from './buildStage.ts';

const view = (steps: { key: string; state: string }[]) => steps.map((s) => `${s.key}:${s.state}`).join(' ');

test('readStage: only real stages; missing or unknown (old phases included) is "working"', () => {
  for (const s of ['queued', 'generating', 'checking', 'repairing']) assert.equal(readStage(s), s);
  for (const s of [undefined, null, '', 'polishing', 'verify', 'generate', 42]) assert.equal(readStage(s), 'working');
});

test('buildSteps: no reported stage shows no steps, only that it is working', () => {
  assert.deepEqual(buildSteps('working'), []);
});

test('buildSteps: the steps follow the stage; no repair step unless a repair happened', () => {
  assert.equal(view(buildSteps('queued')), 'queued:active generating:todo checking:todo done:todo');
  assert.equal(view(buildSteps('generating')), 'queued:done generating:active checking:todo done:todo');
  assert.equal(view(buildSteps('checking')), 'queued:done generating:done checking:active done:todo');
  assert.equal(view(buildSteps('repairing', { repaired: true })), 'queued:done generating:done checking:done repairing:active done:todo');
  // checking the fix stays on the repair step
  assert.equal(view(buildSteps('checking', { repaired: true })), 'queued:done generating:done checking:done repairing:active done:todo');
});

test('buildSteps: ready marks the steps it went through done; failed stops at the current one; unknown stage never shows steps', () => {
  assert.equal(view(buildSteps('checking', { outcome: 'ready' })), 'queued:done generating:done checking:done done:done');
  assert.equal(view(buildSteps('checking', { repaired: true, outcome: 'ready' })), 'queued:done generating:done checking:done repairing:done done:done');
  assert.equal(view(buildSteps('generating', { outcome: 'ready' })), 'queued:done generating:done done:done');
  assert.equal(view(buildSteps('checking', { outcome: 'failed' })), 'queued:done generating:done checking:stopped done:todo');
  assert.deepEqual(buildSteps('working', { outcome: 'ready' }), []);
  assert.deepEqual(buildSteps('working', { outcome: 'failed' }), []);
});

test('readStageText: this app\'s own line for the stage, as one plain bounded line; anything else is null', () => {
  assert.equal(readStageText('Setting up the menu and the WhatsApp order…'), 'Setting up the menu and the WhatsApp order…');
  assert.equal(readStageText('  two\nlines '), 'two lines');
  assert.equal(readStageText(''), null);
  assert.equal(readStageText('…'), null);
  assert.equal(readStageText(42), null);
  assert.equal(readStageText(undefined), null);
  assert.ok(Array.from(readStageText('ж'.repeat(300)) as string).length <= 120);
});
