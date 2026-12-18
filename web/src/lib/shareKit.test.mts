import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import qrcode from 'qrcode-generator';
import { qrSvgPath, shareableUrl, telegramShareUrl, whatsappShareUrl } from './shareKit.ts';
import { SUPPORTED_LOCALES } from '../i18n/locales.ts';

test('only a public https address is shared; the owner-visit signature is stripped', () => {
  assert.equal(shareableUrl('https://my-app.vibebuild.cc'), 'https://my-app.vibebuild.cc');
  assert.equal(shareableUrl('https://my-app.vibebuild.cc/'), 'https://my-app.vibebuild.cc');
  assert.equal(shareableUrl('https://my-app.vibebuild.cc/?vb_own=1.abc'), 'https://my-app.vibebuild.cc');
  assert.equal(shareableUrl('https://my-app.vibebuild.cc/?x=1&vb_own=1.abc'), 'https://my-app.vibebuild.cc/?x=1');
  for (const bad of [null, undefined, '', 'http://my-app.vibebuild.cc', 'javascript:alert(1)', 'https://u:p@my-app.vibebuild.cc', 'not a url']) assert.equal(shareableUrl(bad), null, String(bad));
});

test('WhatsApp and Telegram links carry the encoded text and address', () => {
  const url = 'https://my-app.vibebuild.cc';
  assert.equal(whatsappShareUrl(`Check out my app: ${url}`), 'https://wa.me/?text=Check%20out%20my%20app%3A%20https%3A%2F%2Fmy-app.vibebuild.cc');
  assert.equal(telegramShareUrl(url, 'Mira mi app & más'), 'https://t.me/share/url?url=https%3A%2F%2Fmy-app.vibebuild.cc&text=Mira%20mi%20app%20%26%20m%C3%A1s');
});

test('the QR path draws exactly the dark modules, inside a 4-module quiet zone', () => {
  const value = 'https://my-app.vibebuild.cc';
  const { size, path } = qrSvgPath(value);
  const qr = qrcode(0, 'M'); qr.addData(value, 'Byte'); qr.make();
  const n = qr.getModuleCount();
  assert.equal(size, n + 8);
  const dark = new Set<string>();
  for (const m of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    const [x, y, run] = [Number(m[1]), Number(m[2]), Number(m[3])];
    for (let i = 0; i < run; i++) dark.add(`${y - 4},${x - 4 + i}`);
  }
  let expected = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (qr.isDark(r, c)) { expected++; assert.ok(dark.has(`${r},${c}`), `${r},${c}`); }
  }
  assert.equal(dark.size, expected);
  for (const k of dark) { const [r, c] = k.split(',').map(Number); assert.ok(r >= 0 && c >= 0 && r < n && c < n); }
});

test('every language has the share strings with the same placeholders', () => {
  const read = (l: string) => JSON.parse(readFileSync(new URL(`../i18n/messages/parts/share.${l}.json`, import.meta.url), 'utf8')).share;
  const holes = (s: string) => [...s.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();
  const en = read('en');
  for (const l of SUPPORTED_LOCALES) {
    const m = read(l);
    assert.deepEqual(Object.keys(m).sort(), Object.keys(en).sort(), l);
    for (const k of Object.keys(en)) { assert.ok(m[k].trim(), `${l}.${k}`); assert.deepEqual(holes(m[k]), holes(en[k]), `${l}.${k}`); }
  }
});
