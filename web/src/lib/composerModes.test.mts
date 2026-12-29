// Slides mode and "Attach a document" in the Create page composer: shown only while the API turns them on (GET /api/projects/modes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render } from './testing/renderHelpers.mts';

const golden = readFileSync(new URL('./testing/golden/prompt-input.html', import.meta.url), 'utf8');
const prompt = new URL('../components/builder/PromptInput.tsx', import.meta.url).href;
const base = { onSubmit: () => {}, isGenerating: false };

test('modes off (or not known yet): the composer is byte-identical to today', async () => {
  assert.equal(await render(prompt, 'PromptInput', base), golden);
  assert.equal(await render(prompt, 'PromptInput', { ...base, modes: { slides: false, sourceDoc: false } }), golden);
});

test('slides on: the App | Slides picker shows, App picked, the usual box hint', async () => {
  const html = await render(prompt, 'PromptInput', { ...base, modes: { slides: true, sourceDoc: false } });
  assert.match(html, /aria-pressed="true"[^>]*>App<\/button>/);
  assert.match(html, /aria-pressed="false"[^>]*>Slides<\/button>/);
  assert.ok(!html.includes('Attach a document'));
  assert.ok(!html.includes('What is the deck for?'));
});

test('slides picked: the describe box asks what the deck is for', async () => {
  const html = await render(prompt, 'PromptInput', { ...base, modes: { slides: true, sourceDoc: false }, initialOutputType: 'slides' });
  assert.ok(html.includes('placeholder="What is the deck for? Who will see it?"'));
  assert.match(html, /aria-pressed="true"[^>]*>Slides<\/button>/);
});

test('document on: the Attach button, its hint and the accepted types', async () => {
  const html = await render(prompt, 'PromptInput', { ...base, modes: { slides: false, sourceDoc: true } });
  assert.ok(html.includes('Attach a document'));
  assert.ok(html.includes('PDF, PowerPoint, Word or text. We use only its text to build; the file is not kept.'));
  assert.ok(html.includes('accept=".pdf,.pptx,.docx,.txt,.md,.csv"'));
  assert.ok(!html.includes('>Slides</button>'));
});

test('an attached document shows its name with Remove, in place of the button', async () => {
  const html = await render(prompt, 'PromptInput', { ...base, modes: { slides: true, sourceDoc: true }, initialDoc: { name: 'brief.pdf', data: 'JVBERi0=' } });
  assert.ok(html.includes('brief.pdf'));
  assert.ok(html.includes('aria-label="Remove: brief.pdf"'));
  assert.ok(!html.includes('>Attach a document'));
});

test('a mode the server turned off hides its control even if it was picked before', async () => {
  const html = await render(prompt, 'PromptInput', { ...base, initialOutputType: 'slides', initialDoc: { name: 'brief.pdf', data: 'JVBERi0=' } });
  assert.equal(html, golden);
});
