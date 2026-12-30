import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkDataFile, dataErrorKey, dashErrorKey, base64OfDataUrl, DATA_ACCEPT, MAX_DATA_BYTES } from './dataDash.ts';

test('spreadsheet check: type, size and empty before sending', () => {
  for (const n of ['a.csv', 'B.XLSX', 'c.tsv', 'd.txt']) assert.equal(checkDataFile(n, 100), null, n);
  assert.equal(checkDataFile('a.xls', 100), 'data_type');
  assert.equal(checkDataFile('a.numbers', 100), 'data_type');
  assert.equal(checkDataFile('noext', 100), 'data_type');
  assert.equal(checkDataFile('a.csv', MAX_DATA_BYTES + 1), 'data_too_large');
  assert.equal(checkDataFile('a.csv', MAX_DATA_BYTES), null);
  assert.equal(checkDataFile('a.csv', 0), 'data_empty');
  assert.ok(DATA_ACCEPT.startsWith('.csv,.tsv,.txt,.xlsx'));
});

test('every API refusal code has a message key that exists in English', () => {
  const en = JSON.parse(readFileSync(new URL('../i18n/messages/parts/dataDash.en.json', import.meta.url), 'utf8'));
  const has = (key: string) => key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en) !== undefined;
  for (const code of ['data_missing', 'data_type', 'data_too_large', 'data_unreadable', 'data_empty', 'data_too_many_rows', 'data_too_many_columns', 'data_too_big', 'columns_changed', 'save_failed']) {
    const key = dataErrorKey(code);
    assert.ok(key && has(key), `${code} -> ${key}`);
  }
  assert.equal(dataErrorKey('source_type'), null);
  assert.equal(dataErrorKey(undefined), null);
  assert.equal(dataErrorKey('__proto__'), null);
  for (const line of ['The dashboard could not be made. Please try again.', 'Could not apply the change to the dashboard. Please try again.', 'This project is not a dashboard']) {
    const key = dashErrorKey(` ${line} `);
    assert.ok(key && has(key), line);
  }
  assert.equal(dashErrorKey('The slides could not be made. Please try again.'), null);
});

test('base64 out of a data URL', () => {
  assert.equal(base64OfDataUrl('data:text/csv;base64,YSxi'), 'YSxi');
  assert.equal(base64OfDataUrl('data:text/csv;base64,'), null);
  assert.equal(base64OfDataUrl(null), null);
});
