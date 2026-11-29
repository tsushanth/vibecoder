import test from 'node:test';
import assert from 'node:assert/strict';
import { CHIP_LOCALES, ALL_CHIP_IDS, chipLocaleFor, LANGUAGE_FIRST } from './localeChips.ts';

const sets = Object.values(CHIP_LOCALES);

test('the flag is off unless NEXT_PUBLIC_LANGUAGE_FIRST is exactly "true"', () => {
  assert.equal(process.env.NEXT_PUBLIC_LANGUAGE_FIRST, undefined);
  assert.equal(LANGUAGE_FIRST, false);
});

test('nine chip sets: English, es-419, pt-BR, id, Hinglish, Hindi, Arabic, Turkish, Vietnamese; 3 to 4 chips each', () => {
  assert.deepEqual(Object.keys(CHIP_LOCALES).sort(), ['ar', 'en', 'es419', 'hi', 'hinglish', 'id', 'ptbr', 'tr', 'vi']);
  for (const s of sets) assert.ok(s.chips.length >= 3 && s.chips.length <= 4, s.key);
});

test('ids are unique, start with their set key, and are lower-case words', () => {
  assert.equal(new Set(ALL_CHIP_IDS).size, ALL_CHIP_IDS.length);
  for (const s of sets) for (const c of s.chips) {
    assert.match(c.id, /^[a-z0-9]+_[a-z]+$/, c.id);
    assert.equal(c.id.split('_')[0], s.key, c.id);
  }
});

test('labels are short; prompts are real sentences that fit the composer', () => {
  for (const s of sets) {
    assert.ok(s.heading.trim().length > 0 && s.heading.length <= 40, s.key);
    for (const c of s.chips) {
      assert.ok(c.label.trim().length >= 2 && [...c.label].length <= 24, `${c.id} label`);
      assert.ok(c.prompt.length >= 120 && c.prompt.length <= 600, `${c.id} prompt length ${c.prompt.length}`);
      assert.equal(c.label, c.label.trim());
      assert.equal(c.prompt, c.prompt.trim());
    }
  }
});

test('right-to-left only for Arabic; the lang attribute matches the set', () => {
  for (const s of sets) assert.equal(s.dir, s.key === 'ar' ? 'rtl' : 'ltr', s.key);
  assert.equal(CHIP_LOCALES.ar.lang, 'ar');
  assert.equal(CHIP_LOCALES.es419.lang, 'es-419');
  assert.equal(CHIP_LOCALES.ptbr.lang, 'pt-BR');
  assert.equal(CHIP_LOCALES.hinglish.lang, 'hi-Latn');
  assert.equal(CHIP_LOCALES.hinglish.code, 'hi');
  for (const s of sets) assert.match(s.code, /^[a-z]{2}$/, s.key);
});

test('script is right: Arabic and Hindi sets are in their script, Hinglish and the Latin sets are not', () => {
  const ARABIC = /\p{Script=Arabic}/u, DEVA = /\p{Script=Devanagari}/u, LATIN = /\p{Script=Latin}/u;
  for (const c of CHIP_LOCALES.ar.chips) {
    assert.ok(ARABIC.test(c.label) && ARABIC.test(c.prompt), c.id);
    assert.ok(!LATIN.test(c.label), `${c.id} label has Latin letters`);
    assert.ok(!LATIN.test(c.prompt), `${c.id} prompt has Latin letters`);
  }
  for (const c of CHIP_LOCALES.hi.chips) {
    assert.ok(DEVA.test(c.label) && DEVA.test(c.prompt), c.id);
    assert.ok(!LATIN.test(c.label) && !LATIN.test(c.prompt), `${c.id} has Latin letters`);
  }
  for (const s of sets.filter((x) => x.key !== 'ar' && x.key !== 'hi')) for (const c of s.chips) {
    assert.ok(!ARABIC.test(c.prompt) && !DEVA.test(c.prompt), c.id);
  }
});

test('no hidden direction controls or zero-width characters in any string (an Arabic chip must not carry its own marks)', () => {
  const HIDDEN = /[​-‏‪-‮⁦-⁩﻿]/;
  for (const s of sets) {
    assert.ok(!HIDDEN.test(s.heading), s.key);
    for (const c of s.chips) assert.ok(!HIDDEN.test(c.label) && !HIDDEN.test(c.prompt), c.id);
  }
});

test('these are idea chips, not pack promises: no WhatsApp ordering, payment rail or real-payment wording', () => {
  const BANNED = /whatsapp|wa\.me|\bupi\b|\bpix\b|qris|m-pesa|stripe|paypal|checkout|carrito|sepet|giỏ hàng|trolley|e-?commerce|\bcart\b|online payment|pago en línea|pagamento online|kartu kredit|credit card|بطاقة|واتساب|व्हाट्सऐप|वॉट्सऐप/i;
  for (const s of sets) for (const c of s.chips) assert.ok(!BANNED.test(c.prompt) && !BANNED.test(c.label), c.id);
});

test('every set offers the small-business basics a demand test compares across languages (an order list, a price list)', () => {
  for (const s of sets) {
    const ideas = s.chips.map((c) => c.id.split('_')[1]);
    assert.ok(ideas.includes('orders'), `${s.key} has an order list chip`);
    assert.ok(ideas.includes('prices') || ideas.includes('sales') || ideas.includes('khata'), `${s.key} has a price list or sales chip`);
  }
});

test('chipLocaleFor: site language first, then the first browser language', () => {
  const key = (site: string | undefined, langs?: string[]) => chipLocaleFor(site, langs)?.key ?? null;
  // a site language with its own set
  assert.equal(key('es', ['en-US']), 'es419');
  assert.equal(key('pt', ['pt-PT']), 'ptbr');
  assert.equal(key('hi', ['hi-IN']), 'hi');
  assert.equal(key('hi', ['hi-Latn']), 'hinglish', 'the site maps hi-Latn to Hindi; the chips follow the script');
  assert.equal(key('es', ['hi-Latn']), 'es419', 'only an English or Hindi site is overridden');
  // a site language without a set: none (no English ideas under a French page)
  for (const site of ['fr', 'de', 'ja', 'zh', 'zh-TW', 'zh-HK', 'ko', 'it']) assert.equal(key(site, ['ar']), null, site);
  // English site: the first browser language decides
  assert.equal(key('en', ['ar-EG', 'en']), 'ar');
  assert.equal(key('en', ['ar']), 'ar');
  assert.equal(key('en', ['tr-TR']), 'tr');
  assert.equal(key('en', ['vi']), 'vi');
  assert.equal(key('en', ['id-ID']), 'id');
  assert.equal(key('en', ['in']), 'id');
  assert.equal(key('en', ['es-MX']), 'es419');
  assert.equal(key('en', ['es-ES']), 'es419');
  assert.equal(key('en', ['pt-BR']), 'ptbr');
  assert.equal(key('en', ['hi']), 'hi');
  assert.equal(key('en', ['hi-Latn']), 'hinglish');
  assert.equal(key('en', ['hi_Latn']), 'hinglish');
  assert.equal(key('en', ['en-IN']), 'hinglish');
  assert.equal(key('en', ['en-US']), 'en');
  assert.equal(key('en', ['en-GB', 'es']), 'en');
  assert.equal(key('en', ['ru-RU']), null);
  assert.equal(key('en', ['fa']), null);
  assert.equal(key('en', ['EN-us']), 'en');
  // no information: English
  assert.equal(key('en', []), 'en');
  assert.equal(key('en', undefined), 'en');
  assert.equal(key(undefined, ['ar']), 'ar');
  assert.equal(key('en', ['', '  ', 'tr']), 'tr');
});

test('chipLocaleFor never throws on odd input and never matches inherited object keys', () => {
  for (const bad of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(chipLocaleFor('en', [bad]), null, bad);
    assert.equal(chipLocaleFor(bad, ['en']), null, bad);
  }
  assert.equal(chipLocaleFor('en', [123 as unknown as string]).key, 'en');
});
