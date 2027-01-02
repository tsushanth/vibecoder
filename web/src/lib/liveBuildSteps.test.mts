// The landing page's example build (components/landing/LiveBuild.tsx) ticks through its steps on a timer. A browser that translates the
// page (Chrome, Google Translate) wraps every text node in its own <font> element; if React then swaps one of those text nodes for an
// element, its removeChild throws "The node to be removed is not a child of this node" and the page stops (web failure on path "/").
// The rule checked here: in every step, each direct child of the <li> is an element holding only elements (no text sitting next to an
// element), each leaf element holds only text, and from one stage to the next a step only gains elements, never changes one's kind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { render } from './testing/renderHelpers.mts';

const liveBuild = new URL('../components/landing/LiveBuild.tsx', import.meta.url).href;

type Node = { tag: string; children: Node[] } | { text: string };

/** A tiny parser for the static markup of the step list (spans, li, ol, p, figcaption; no attributes are needed). */
function parse(html: string): Node[] {
  const root: { tag: string; children: Node[] } = { tag: '#root', children: [] };
  const stack = [root];
  const re = /<(\/?)([a-z0-9]+)[^>]*?(\/?)>|([^<]+)/g;
  for (const m of html.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[4] !== undefined) { top.children.push({ text: m[4] }); continue; }
    if (m[1]) { stack.pop(); continue; }
    const el = { tag: m[2], children: [] as Node[] };
    top.children.push(el);
    if (!m[3]) stack.push(el);
  }
  return root.children;
}

const isEl = (n: Node): n is { tag: string; children: Node[] } => 'tag' in n;
function find(nodes: Node[], tag: string): Array<{ tag: string; children: Node[] }> {
  return nodes.flatMap((n) => (isEl(n) ? [...(n.tag === tag ? [n] : []), ...find(n.children, tag)] : []));
}

/** The shape of a subtree with the text left out: "text" for a text node, tag(children) for an element. */
const shape = (n: Node): string => (isEl(n) ? `${n.tag}(${n.children.map(shape).join(',')})` : 'text');

function assertNoMixedText(n: Node, where: string) {
  if (!isEl(n)) return;
  const kinds = new Set(n.children.map((c) => (isEl(c) ? 'el' : 'text')));
  assert.ok(kinds.size <= 1, `${where}: <${n.tag}> mixes a bare text node with elements (${shape(n)}); a translated page breaks on it`);
  n.children.forEach((c) => assertNoMixedText(c, where));
}

function stepsAt(html: string) {
  const nodes = parse(html);
  const caption = find(nodes, 'figcaption');
  const items = find(caption.length ? caption : nodes, 'li');
  assert.equal(items.length, 4, 'four build steps');
  return items;
}

test('the landing example build, as first rendered, has no step text sitting next to an element', async () => {
  const html = await render(liveBuild, 'LiveBuild');
  stepsAt(html).forEach((li, i) => assertNoMixedText(li, `step ${i} at load`));
});

test('across every stage no step swaps a text node for an element (only elements are added at the end)', async () => {
  const mod = await import(liveBuild);
  assert.equal(typeof mod.BuildSteps, 'function', 'LiveBuild exports the step list');
  const stages = [];
  for (let stage = 0; stage <= 4; stage++) stages.push(stepsAt(await render(liveBuild, 'BuildSteps', { stage })));
  for (let stage = 0; stage <= 4; stage++) stages[stage].forEach((li, i) => assertNoMixedText(li, `step ${i} at stage ${stage}`));
  for (let stage = 1; stage <= 4; stage++) {
    for (let i = 0; i < 4; i++) {
      const before = shape(stages[stage - 1][i]);
      const after = shape(stages[stage][i]);
      // the new shape keeps the old one, with elements only appended (the "Live at ..." address joins the last step)
      const prefix = before.replace(/\)+$/, '');
      assert.ok(after === before || after.startsWith(prefix), `step ${i} changes from ${before} to ${after} at stage ${stage}`);
    }
  }
  const last = stages[4][3];
  const text = JSON.stringify(last);
  assert.ok(text.includes('Live') && text.includes(' at habit-tracker.vibebuild.cc'), 'the finished step still reads "Live at habit-tracker.vibebuild.cc"');
});

// Same failure, other shape: a conditional element (a spinner) inserted right before a bare text label. React inserts it with
// insertBefore(spinner, textNode); on a translated page that text node lives inside the translator's <font>, and insertBefore throws.
// Every component is scanned: a line `{cond && <el/>}` (or `{cond && spinner}`) directly followed by a bare text child such as
// `{t('label')}` must wrap the text in an element instead.
test('no component inserts a conditional element right before a bare text label', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const src = fileURLToPath(new URL('..', import.meta.url));
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'));
  const cond = /^\s*\{[^{}]*&&\s*(<[^>]*\/>|[a-zA-Z]+)\}\s*$/;
  const bareText = /^\s*\{[^<{}]*\}\s*$/;
  const hits: string[] = [];
  for (const f of files) {
    const lines = readFileSync(src + f, 'utf8').split('\n');
    for (let i = 0; i + 1 < lines.length; i++) {
      if (cond.test(lines[i]) && bareText.test(lines[i + 1]) && !lines[i + 1].trim().startsWith('{/*')) hits.push(`${f}:${i + 2} ${lines[i + 1].trim()}`);
    }
  }
  assert.ok(files.length > 50, 'the scan sees the components');
  assert.deepEqual(hits, [], 'wrap these labels in a <span> so a translated page cannot break on them');
});
