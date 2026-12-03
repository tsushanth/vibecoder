import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { appSiteUrl, pollSiteUrl, usesPlatform, withStorageShim } from './previewSource.ts';

test('an app uses the platform when the platform put its SDK in the bundle', () => {
  assert.equal(usesPlatform([{ path: 'index.html' }, { path: 'vibe.js' }]), true);
  assert.equal(usesPlatform([{ path: 'js/vibe-verify.js' }]), true);
  assert.equal(usesPlatform([{ path: 'index.html' }, { path: 'myvibe.js' }, { path: 'vibedata.js' }]), false);
});

test('only a generated app\'s own https site is ever framed with its origin', () => {
  assert.equal(appSiteUrl('https://preview-abc123def456.vibebuild.cc'), 'https://preview-abc123def456.vibebuild.cc/');
  assert.equal(appSiteUrl('https://my-shop.vibebuild.cc/x?y=1'), 'https://my-shop.vibebuild.cc/');
  for (const bad of [null, '', 'nonsense', 'http://a.vibebuild.cc', 'https://vibebuild.cc', 'https://www.vibebuild.cc', 'https://a.b.vibebuild.cc',
    'https://a.vibebuild.cc.evil.test', 'https://evilvibebuild.cc', 'https://u:p@a.vibebuild.cc', 'https://a.vibebuild.cc:8443', 'javascript:alert(1)']) {
    assert.equal(appSiteUrl(bad as string), null, String(bad));
  }
});

// The inline preview has no origin: reading window.localStorage throws.
function blockedWindow() {
  const win: Record<string, unknown> = {};
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(win, name, { configurable: true, get() { throw Object.assign(new Error('denied'), { name: 'SecurityError' }); } });
  }
  return win;
}
const runShim = (win: Record<string, unknown>) => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(withStorageShim(''))![1];
  vm.runInNewContext(script, { window: win });
  return win;
};

test('the shim gives a blocked preview working storage', () => {
  const ls = runShim(blockedWindow()).localStorage as Storage & Record<string, string>;
  assert.equal(ls.getItem('a'), null);
  ls.setItem('a', 1 as unknown as string);
  ls.b = 'two';
  assert.equal(ls.getItem('a'), '1');
  assert.equal(ls['a'], '1');
  assert.equal(ls.getItem('b'), 'two');
  assert.equal(ls.length, 2);
  assert.deepEqual(Object.keys(ls), ['a', 'b']);
  assert.equal(JSON.stringify(ls), '{"a":"1","b":"two"}');
  assert.equal(ls.key(1), 'b');
  assert.equal(ls.key(9), null);
  delete ls.b;
  ls.removeItem('a');
  assert.equal(ls.length, 0);
  ls.setItem('c', 'x');
  ls.clear();
  assert.equal(ls.getItem('c'), null);
});

test('the shim leaves storage that works alone', () => {
  const real = { getItem: () => 'kept' };
  const win = runShim({ localStorage: real, sessionStorage: real });
  assert.equal(win.localStorage, real);
});

test('the shim goes in before the app\'s own scripts and changes nothing else', () => {
  const doc = '<!doctype html><html><head><script>var price="$&$\'"</script></head><body><header>h</header></body></html>';
  const out = withStorageShim(doc);
  assert.ok(out.indexOf('Object.defineProperty') < out.indexOf('var price'));
  assert.equal(out.replace(/<script>\(function\(\)\{\nfunction store[\s\S]*?<\/script>/, ''), doc);
  assert.ok(withStorageShim('<!doctype html><header>x</header>').startsWith('<!doctype html><script>'));
  assert.ok(withStorageShim('<p>x</p>').startsWith('<script>'));
});

const tick = () => new Promise((r) => setTimeout(r, 20));
test('asking for the site stops at the first usable address', async () => {
  const answers = [() => { throw new Error('404'); }, () => ({ previewUrl: null }), () => ({ previewUrl: 'https://prev-1.vibebuild.cc' }), () => ({ previewUrl: 'https://never.vibebuild.cc' })];
  let n = 0;
  const got: string[] = [];
  pollSiteUrl(async () => answers[n++](), (u) => got.push(u), [0, 0, 0, 0]);
  for (let i = 0; i < 6; i++) await tick();
  assert.deepEqual(got, ['https://prev-1.vibebuild.cc/']);
  assert.equal(n, 3);
});
test('the published address wins, asking gives up after the last delay, and stopping stops', async () => {
  const got: string[] = [];
  pollSiteUrl(async () => ({ publishedUrl: 'https://live.vibebuild.cc', previewUrl: 'https://prev-1.vibebuild.cc' }), (u) => got.push(u), [0]);
  let n = 0;
  pollSiteUrl(async () => { n++; return {}; }, (u) => got.push(u), [0, 0]);
  const stop = pollSiteUrl(async () => ({ publishedUrl: 'https://late.vibebuild.cc' }), (u) => got.push(u), [5]);
  stop();
  for (let i = 0; i < 6; i++) await tick();
  assert.deepEqual(got, ['https://live.vibebuild.cc/']);
  assert.equal(n, 2);
});
