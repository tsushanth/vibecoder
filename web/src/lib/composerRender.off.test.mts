// Flag OFF (NEXT_PUBLIC_LANGUAGE_FIRST unset): the landing prompt box and the Create page composer render EXACTLY what they rendered before
// the language-first change. The golden files are the output of the components at the commit before that change, produced with this same
// helper (VB_SRC_ROOT pointing at a copy of that commit's src/). Any markup change with the flag off fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render } from './testing/renderHelpers.mts';

const golden = (f: string) => readFileSync(new URL(`./testing/golden/${f}`, import.meta.url), 'utf8');
const hero = new URL('../components/landing/HeroComposer.tsx', import.meta.url).href;
const prompt = new URL('../components/builder/PromptInput.tsx', import.meta.url).href;

test('flag off: the build-time flag is not set in this process', () => {
  assert.equal(process.env.NEXT_PUBLIC_LANGUAGE_FIRST, undefined);
});

test('flag off: the landing prompt box markup is byte-identical to the version before language-first', async () => {
  const html = await render(hero, 'HeroComposer');
  assert.equal(html, golden('hero-composer.html'));
  assert.ok(html.includes('aria-label="Starting points"') && html.includes('Habit tracker'));
  assert.ok(!html.includes('dir="auto"') && !html.includes(' lang='), 'no language-first attribute');
});

test('flag off: the Create page composer markup is byte-identical to the version before language-first', async () => {
  const html = await render(prompt, 'PromptInput', { onSubmit: () => {}, isGenerating: false });
  assert.equal(html, golden('prompt-input.html'));
  assert.ok(!html.includes('data-testid="locale-chips"') && !html.includes('dir="auto"'));
  assert.ok(html.includes('title="Build a personal portfolio'), 'the generic chips keep their tooltip with the flag off');
});
