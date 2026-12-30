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

test('dashboard off: the picker and composer are exactly as before (golden; slides-on markup unchanged)', async () => {
  assert.equal(await render(prompt, 'PromptInput', { ...base, modes: { slides: false, sourceDoc: false, quickEdit: false, dataDash: false } }), golden);
  const before = await render(prompt, 'PromptInput', { ...base, modes: { slides: true, sourceDoc: true } });
  assert.equal(await render(prompt, 'PromptInput', { ...base, modes: { slides: true, sourceDoc: true, quickEdit: false, dataDash: false } }), before);
  assert.ok(!/aria-pressed="(true|false)"[^>]*>Dashboard<\/button>/.test(before));
});

test('dashboard on: App | Dashboard picker (Slides only when that is on too), App picked, no spreadsheet control yet', async () => {
  const html = await render(prompt, 'PromptInput', { ...base, modes: { slides: false, sourceDoc: false, quickEdit: false, dataDash: true } });
  assert.match(html, /aria-pressed="true"[^>]*>App<\/button>/);
  assert.match(html, /aria-pressed="false"[^>]*>Dashboard<\/button>/);
  assert.ok(!html.includes('>Slides</button>'));
  assert.ok(!html.includes('Attach a spreadsheet'));
  const both = await render(prompt, 'PromptInput', { ...base, modes: { slides: true, sourceDoc: false, quickEdit: false, dataDash: true } });
  assert.match(both, />App<\/button>.*>Slides<\/button>.*>Dashboard<\/button>/s);
});

test('dashboard picked: its hint, the spreadsheet control with its types, and no document control', async () => {
  const html = await render(prompt, 'PromptInput', { ...base, modes: { slides: false, sourceDoc: true, quickEdit: false, dataDash: true }, initialOutputType: 'dashboard' });
  assert.ok(html.includes('placeholder="What should the dashboard show? For example: revenue by month and by region."'));
  assert.match(html, /aria-pressed="true"[^>]*>Dashboard<\/button>/);
  assert.ok(html.includes('Attach a spreadsheet'));
  assert.ok(html.includes('accept=".csv,.tsv,.txt,.xlsx,'));
  assert.ok(html.includes('only the column names, a few sample rows and totals are sent to the AI'));
  assert.ok(!html.includes('Attach a document'));
  const withFile = await render(prompt, 'PromptInput', { ...base, modes: { slides: false, sourceDoc: false, quickEdit: false, dataDash: true }, initialOutputType: 'dashboard', initialDataFile: { name: 'sales.xlsx', data: 'UEsDBA==' } });
  assert.ok(withFile.includes('aria-label="Remove: sales.xlsx"'));
  assert.ok(!withFile.includes('>Attach a spreadsheet'));
});

test('dashboard picked before but the server turned it off: nothing of it shows', async () => {
  const html = await render(prompt, 'PromptInput', { ...base, initialOutputType: 'dashboard', initialDataFile: { name: 'sales.csv', data: 'YQ==' } });
  assert.equal(html, golden);
});
