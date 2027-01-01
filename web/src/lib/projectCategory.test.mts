import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CATEGORIES, classifyProject, wordRe } from './projectCategory.ts';

const cls = (title: string, description: string | null = null) => classifyProject({ title, description });

test('five categories in the Android order', () => {
  assert.deepEqual([...CATEGORIES], ['all', 'games', 'tools', 'sites', 'trackers']);
});

test('whole words only, with an optional plural s/x, in any script', () => {
  assert.equal(cls('Snake'), 'games');
  assert.equal(cls('My puzzles'), 'games');
  assert.equal(cls('Petit jeu de mots'), 'games');
  assert.equal(cls('Les jeux'), 'games');
  assert.equal(cls('لعبة الذاكرة'), 'games');
  assert.equal(cls('2048'), 'games');
  assert.equal(cls('Tic-Tac-Toe'), 'games');
  assert.equal(cls('Habit tracker'), 'trackers');
  assert.equal(cls('Bakery', 'a restaurant website'), 'sites');
  assert.equal(cls('Calculator'), 'tools');
  // no partial words: "jeu" is not in "jeune", "store" is not in "restore", "game" is not in "endgames2"
  assert.equal(cls('Jeune'), 'tools');
  assert.equal(cls('Restore photos'), 'tools');
  assert.equal(cls('xgame'), 'tools');
  assert.equal(cls('game2'), 'tools');
  assert.equal(cls('éjeu'), 'tools');
  // a word at the start, after punctuation, and after another match
  assert.equal(cls('(quiz)'), 'games');
  assert.equal(cls('chess,quiz'), 'games');
});

test('wordRe is stateless across calls (no g flag) and matches at the start of the text', () => {
  const re = wordRe(['game']);
  assert.equal(re.test('game'), true);
  assert.equal(re.test('game'), true);
  assert.equal(re.test('a game'), true);
  assert.equal(re.test('agame'), false);
});

// Safari before 16.4 (iOS 15 and early iOS 16) cannot parse lookbehind. A lookbehind in any module the browser loads
// throws "Invalid regular expression: invalid group specifier name" when the module runs and takes the whole page down
// (seen on Explore, issue h-38db6480e1). Only *.test.* files, which run in Node, may use one.
test('no regex lookbehind in browser code under web/src', () => {
  const root = new URL('..', import.meta.url).pathname;
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(m?[jt]sx?)$/.test(name) || /\.test\.m?[jt]sx?$/.test(name)) continue;
      readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (line.includes('(?<!') || line.includes('(?<=')) offenders.push(`${p.slice(root.length)}:${i + 1}`);
      });
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});
