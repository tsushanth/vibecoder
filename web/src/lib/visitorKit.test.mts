import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FIRST_VISITOR_KIT, kitState, showKit, visitsBucket, whatsappShareUrl } from './visitorKit.ts';

test('the kit is off unless the flag is set to 1 at build time', () => {
  assert.equal(process.env.NEXT_PUBLIC_FIRST_VISITOR_KIT, undefined);
  assert.equal(FIRST_VISITOR_KIT, false);
  assert.equal(showKit({ isOwner: true, liveUrl: 'https://my-app.vibebuild.cc' }), false);
  assert.equal(showKit({ flag: true, isOwner: true, liveUrl: 'https://my-app.vibebuild.cc' }), true);
  assert.equal(showKit({ flag: true, isOwner: false, liveUrl: 'https://my-app.vibebuild.cc' }), false, 'only the creator');
  assert.equal(showKit({ flag: true, isOwner: true, liveUrl: null }), false, 'only once published');
  assert.equal(showKit({ flag: true, isOwner: true, liveUrl: 'javascript:alert(1)' }), false);
});

test('the WhatsApp link has no recipient: text only, encoded, bounded', () => {
  const u = whatsappShareUrl('Check out my app: https://my-app.vibebuild.cc');
  assert.equal(u, 'https://wa.me/?text=Check%20out%20my%20app%3A%20https%3A%2F%2Fmy-app.vibebuild.cc');
  assert.ok(u.startsWith('https://wa.me/?text='));
  assert.doesNotMatch(u, /wa\.me\/\+?\d/);
  assert.doesNotMatch(u, /[?&]phone=/);
  assert.ok(whatsappShareUrl('x'.repeat(5000)).length < 700);
  assert.equal(new URL(whatsappShareUrl('a&phone=15551234567')).searchParams.get('phone'), null, 'text cannot add a parameter');
});

test('visit count states: unknown is never shown as zero', () => {
  assert.equal(kitState(undefined), 'unknown');
  assert.equal(kitState({ total: 0, today: 0, last7Days: 0 }), 'empty');
  assert.equal(kitState({ total: 3, today: 0, last7Days: 3 }), 'has_visits');
  assert.deepEqual([0, 1, 9, 10, 400].map(visitsBucket), ['zero', '1_9', '1_9', '10plus', '10plus']);
});

test('the kit strings exist in English and use only plain placeholders', () => {
  const en = JSON.parse(readFileSync(new URL('../i18n/messages/parts/apps.en.json', import.meta.url), 'utf8')).apps.kit;
  for (const k of ['title', 'copyLink', 'linkCopied', 'whatsapp', 'visitsCount', 'emptyBody']) assert.equal(typeof en[k], 'string', k);
  assert.match(en.visitsCount, /\{count, plural,/);
});
