import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SCREENSHOT_COPY, DEFAULT_BUILD_PROMPT, COPY_STATUS, NOTE_MAX } from './fromScreenshotCopy.ts';
import { COUNTED_PATHS } from './analytics.ts';

const here = new URL('.', import.meta.url).pathname;
const drafts = readFileSync(join(here, '../../../docs/from-screenshot-copy-DRAFT.md'), 'utf8');
// In a markdown table a literal pipe is written \| .
const draftText = drafts.replace(/\\\|/g, '|');

test('the copy is marked as approved by the owner', () => {
  assert.match(COPY_STATUS, /APPROVED/);
  assert.match(drafts, /Status: \*\*approved/i);
});

test('every string the page can show is written out in the drafts file for approval', () => {
  for (const [id, text] of Object.entries(SCREENSHOT_COPY)) {
    assert.ok(draftText.includes(text), `drafts file is missing ${id}: ${text}`);
  }
  assert.ok(draftText.includes(DEFAULT_BUILD_PROMPT), 'drafts file is missing DEFAULT_BUILD_PROMPT');
});

test('the consent line, the provider disclosure and the not-kept line exist and say what the report asked for', () => {
  assert.match(SCREENSHOT_COPY.consentLine, /sent to AI model companies/);
  assert.match(SCREENSHOT_COPY.consentLine, /private pages or personal details/);
  assert.match(SCREENSHOT_COPY.providerDisclosure, /have their own terms/);
  assert.match(SCREENSHOT_COPY.providerDisclosure, /not checked how long they keep it/);
  assert.match(SCREENSHOT_COPY.providerDisclosure, /can see it once you publish/);
});

test('no vendor names and no dash punctuation in customer-facing wording', () => {
  const all = Object.values(SCREENSHOT_COPY).join(' ') + ' ' + DEFAULT_BUILD_PROMPT;
  assert.doesNotMatch(all, /openai|openrouter|moonshot|anthropic|claude|gpt|kimi|chatgpt|google/i);
  assert.doesNotMatch(all, /—/); // em dash
});

test('the build description always fits the endpoint limit', () => {
  assert.ok(DEFAULT_BUILD_PROMPT.length + 'Also: '.length + NOTE_MAX < 2000);
});

test('the wording lives in one place: no other source file repeats the consent text', () => {
  const root = join(here, '..');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(ts|tsx|mts)$/.test(name) || /fromScreenshotCopy/.test(name)) continue;
      const src = readFileSync(p, 'utf8');
      for (const text of [SCREENSHOT_COPY.consentLine, SCREENSHOT_COPY.providerDisclosure, SCREENSHOT_COPY.buildButton]) {
        if (src.includes(text)) offenders.push(`${p}: ${text.slice(0, 30)}`);
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});

test('the page and its component read the copy module', () => {
  const comp = readFileSync(join(here, '../components/screenshot/FromScreenshot.tsx'), 'utf8');
  const page = readFileSync(join(here, '../app/from-screenshot/page.tsx'), 'utf8');
  assert.match(comp, /fromScreenshotCopy/);
  assert.match(page, /fromScreenshotCopy/);
  assert.match(comp, /COPY\.consentLine/);
  assert.match(comp, /COPY\.providerDisclosure/);
});

test('the page is counted by the cookieless visit counter', () => {
  assert.ok((COUNTED_PATHS as readonly string[]).includes('/from-screenshot'));
});

test('the page sets no cookie and loads no tracker of its own', () => {
  const comp = readFileSync(join(here, '../components/screenshot/FromScreenshot.tsx'), 'utf8');
  assert.doesNotMatch(comp, /document\.cookie|gtag|fbq|plausible|posthog/i);
});
