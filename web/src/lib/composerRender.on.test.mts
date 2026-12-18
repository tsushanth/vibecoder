// Flag ON (set before anything is imported): before the browser language is known the landing page shows no chips at all, only a spacer,
// so a visitor never sees English chips flash and then swap for their language. The Create page shows no language row until it knows either.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.NEXT_PUBLIC_LANGUAGE_FIRST = 'true';
const { render } = await import('./testing/renderHelpers.mts');

const hero = new URL('../components/landing/HeroComposer.tsx', import.meta.url).href;
const prompt = new URL('../components/builder/PromptInput.tsx', import.meta.url).href;

test('flag on, server render: no English chips and no language chips before the language is known; the spacer keeps the height', async () => {
  const html = await render(hero, 'HeroComposer');
  assert.ok(!html.includes('Habit tracker') && !html.includes('Quiz game') && !html.includes('aria-label="Starting points"'));
  assert.ok(!html.includes('<button class="rounded-lg border border-border px-3.5') || html.includes('Build it'));
  assert.ok(html.includes('min-h-[2.5rem]') && html.includes('aria-hidden="true"'));
  assert.ok(html.includes('dir="auto"'), 'the prompt box follows the direction of what is typed');
});

test('flag on, server render: the Create page has no language row yet, no tooltips on the generic chips, dir=auto on the box', async () => {
  const html = await render(prompt, 'PromptInput', { onSubmit: () => {}, isGenerating: false });
  assert.ok(!html.includes('data-testid="locale-chips"'));
  assert.ok(!html.includes('title="Build a personal portfolio'));
  assert.ok(html.includes('dir="auto"'));
});
