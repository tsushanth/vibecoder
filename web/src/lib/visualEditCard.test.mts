// Visual edit card: with quick edit off (the server does not turn it on, or says nothing) the card is byte-identical to visual edit v1
// (#582). The golden files are the card's output at the commit before quick edit, made with this same helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render } from './testing/renderHelpers.mts';

const golden = (f: string) => readFileSync(new URL(`./testing/golden/${f}`, import.meta.url), 'utf8');
const card = new URL('../components/plan/VisualEditCard.tsx', import.meta.url).href;
const el = { tag: 'h1', text: 'Fresh bread', path: 'header > h1.title', html: '<h1 class="title">Fresh bread</h1>', color: 'rgb(17, 17, 17)', bg: 'rgba(0, 0, 0, 0)' };
const base = { onSend: () => {}, onClear: () => {} };

test('quick edit off: the card markup is unchanged', async () => {
  assert.equal(await render(card, 'VisualEditCard', { ...base, el }), golden('visual-edit-card.html'));
  // a picked size from a newer reporter changes nothing while quick edit is off
  assert.equal(await render(card, 'VisualEditCard', { ...base, el: { ...el, text: '', size: '24px' }, disabled: true }), golden('visual-edit-card-notext.html'));
  assert.equal(await render(card, 'VisualEditCard', { ...base, el: { ...el, size: '24px' } }), golden('visual-edit-card.html'));
});

test('quick edit on: the size control, its labels and the new hint', async () => {
  const html = await render(card, 'VisualEditCard', { ...base, el: { ...el, size: '24px' }, onQuickEdit: async () => ({ kind: 'saved', bundle: 'B' }) });
  assert.ok(html.includes('Text size'));
  assert.ok(html.includes('aria-label="Smaller"') && html.includes('aria-label="Larger"'));
  assert.ok(html.includes('>24px<'));
  assert.ok(html.includes('Text, colour and size edits are saved straight away and do not count as a change.'));
  assert.ok(!html.includes('Each edit is sent as a change'));
  assert.ok(!html.includes('>Undo<') && !html.includes('>Saved<'), 'nothing saved yet');
});

test('quick edit on without a picked size: no size control', async () => {
  const html = await render(card, 'VisualEditCard', { ...base, el, onQuickEdit: async () => ({ kind: 'saved', bundle: 'B' }) });
  assert.ok(!html.includes('Text size'));
  assert.ok(html.includes('saved straight away'));
});
