import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { CHIP_LOCALES, ALL_CHIP_IDS, chipLocaleFor, chipSetsFor, LANGUAGE_FIRST } from './localeChips.ts';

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

// Words for taking money, in the languages of the sets, and the names of local payment rails and wallets. "Who still owes / has not paid"
// is status tracking and is allowed, so the bare verb "pay" is not on the list, but the noun "payment" and a rail or card name are.
const BANNED_WORDS = [
  'whatsapp', 'wa\\.me', 'upi', 'pix', 'qris', 'm-pesa', 'mpesa', 'stripe', 'paypal', 'paytm', 'phonepe', 'gpay', 'google pay', 'apple pay', 'gopay', 'ovo',
  'dana', 'shopeepay', 'linkaja', 'mercado pago', 'picpay', 'boleto', 'checkout', 'cart', 'e-?commerce', 'online payment', 'payments?', 'credit card', 'debit card',
  'pago', 'pagos', 'pago en línea', 'tarjeta', 'pagamento', 'pagamentos', 'cartão', 'cartao', 'pembayaran', 'kartu kredit', 'kartu debit', 'ödeme', 'odeme', 'kredi kartı',
  'sepet', 'carrito', 'thanh toán', 'thẻ tín dụng', 'giỏ hàng', 'bhugtan', 'bhugtaan',
];
const BANNED = new RegExp(`(?<![\\p{L}\\p{N}])(?:${BANNED_WORDS.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
const BANNED_NON_LATIN = /الدفع|الدّفع|بطاقة ائتمان|واتساب|भुगतान|पेमेंट|व्हाट्सऐप|वॉट्सऐप|यूपीआई|पेटीएम|फोनपे/u;

test('these are idea chips, not pack promises: no WhatsApp ordering, payment, payment rail, wallet or card wording', () => {
  for (const s of sets) for (const c of s.chips) {
    assert.ok(!BANNED.test(c.prompt) && !BANNED.test(c.label), `${c.id}: ${c.prompt.match(BANNED)?.[0]}`);
    assert.ok(!BANNED_NON_LATIN.test(c.prompt) && !BANNED_NON_LATIN.test(c.label), c.id);
  }
});

test('the ban list itself catches the words it is meant to (so it cannot rot into a list that matches nothing)', () => {
  for (const t of ['Accept payment by card', 'pay with GoPay', 'bayar lewat OVO', 'Paytm or PhonePe', 'Mercado Pago', 'PicPay', 'pagamento online', 'pembayaran', 'ödeme alın', 'thanh toán', 'kredi kartı', 'tarjeta de crédito', 'Stripe', 'WhatsApp order', 'UPI se', 'Pix']) {
    assert.ok(BANNED.test(t) || BANNED_NON_LATIN.test(t), t);
  }
  for (const t of ['who still owes money', 'quem ainda não pagou', 'borcu olan müşteriler', 'which customers have not paid', 'dana pensiun'.replace('dana', 'danau')]) assert.ok(!BANNED.test(t), t);
  for (const t of ['الدفع', 'भुगतान', 'واتساب']) assert.ok(BANNED_NON_LATIN.test(t), t);
});

// The generator builds single-device apps (data stays in the visitor's own browser). A chip that says a customer picks, books or sees
// something, or that the owner changes something customers see, would publish an app that cannot do it. These chips are owner-only tools.
// A phrase blacklist cannot judge meaning (36 rephrasings such as "the customer books a slot" or "el cliente reserva" passed the old one), so the
// guards are: (1) the exact approved text of every chip is pinned below, so ANY edit fails loudly and goes through a deliberate re-approval;
// (2) a few positive rules that name the single-device wording in each chip's own language; (3) a short list of known bad phrases.
const SNAPSHOT = new URL('./testing/golden/chips.approved.json', import.meta.url);
const snapshotOf = () => Object.fromEntries(Object.entries(CHIP_LOCALES).map(([k, s]) => [k, {
  lang: s.lang, code: s.code, dir: s.dir, heading: s.heading,
  chips: s.chips.map((c) => ({ id: c.id, label: c.label, prompt: c.prompt })),
}]));

test('every chip is pinned: the heading, label and prompt of all 36 chips equal the approved text, character for character', () => {
  if (process.env.CHIP_SNAPSHOT_WRITE === '1') writeFileSync(SNAPSHOT, `${JSON.stringify(snapshotOf(), null, 2)}\n`);
  const approved = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as ReturnType<typeof snapshotOf>;
  const now = snapshotOf();
  assert.equal(Object.values(approved).reduce((n, s) => n + s.chips.length, 0), 36, 'the approved file holds 36 chips');
  assert.deepEqual(Object.keys(now), Object.keys(approved), 'the same chip sets, in the same order');
  for (const key of Object.keys(approved) as Array<keyof typeof approved>) {
    assert.equal(now[key].heading, approved[key].heading, `${key} heading changed`);
    assert.deepEqual({ ...now[key], chips: undefined }, { ...approved[key], chips: undefined }, `${key} set attributes changed`);
    assert.deepEqual(now[key].chips.map((c) => c.id), approved[key].chips.map((c) => c.id), `${key}: chip ids changed`);
    for (const [i, c] of approved[key].chips.entries()) {
      assert.equal(now[key].chips[i].label, c.label, `${c.id} label changed: chip wording needs re-approval (docs/language-first-chips.md native-review list), then CHIP_SNAPSHOT_WRITE=1 node --test src/lib/localeChips.test.mts`);
      assert.equal(now[key].chips[i].prompt, c.prompt, `${c.id} prompt changed: chip wording needs re-approval (docs/language-first-chips.md native-review list), then CHIP_SNAPSHOT_WRITE=1 node --test src/lib/localeChips.test.mts`);
    }
  }
});

// The single-device sentence and the owner-only framing, in each set's own language (an English sentence inside an Arabic chip does not count).
const STAYS_HERE: Record<string, RegExp> = {
  en: /It stays on this device\./, es419: /Se guarda en este celular\./, ptbr: /Fica salva neste celular\./, id: /Tersimpan di HP ini\./,
  hinglish: /isi phone me save rahe\./, hi: /इसी फ़ोन में सेव रहे।/, ar: /(?:محفوظة|محفوظًا) على هذا الهاتف\./u, tr: /[Bb]u telefonda kayıtlı kalsın\./, vi: /(?:lưu|Lưu) trên điện thoại này\./u,
};
const OWNER_ONLY: Record<string, RegExp> = {
  en: /only I use/, es419: /solo uso yo/, ptbr: /só para eu usar/, id: /hanya saya pakai/, ar: /أستخدمه وحدي/, tr: /Sadece benim kullandığım/, vi: /chỉ mình tôi dùng/,
};

test('every price and booking chip says, in its own language, that the data stays on this device; every booking chip says only the owner uses it', () => {
  let priceOrBooking = 0, booking = 0;
  for (const s of sets) for (const c of s.chips) {
    const idea = c.id.split('_')[1];
    if (idea !== 'prices' && idea !== 'booking') continue;
    priceOrBooking++;
    assert.match(c.prompt, STAYS_HERE[s.key], `${c.id} must say it stays on this device, in ${s.key}`);
    if (idea === 'booking') {
      booking++;
      assert.match(c.prompt, OWNER_ONLY[s.key], `${c.id} must say only the owner uses it, in ${s.key}`);
    }
  }
  assert.equal(priceOrBooking, 15, 'the 8 price and 7 booking chips');
  assert.equal(booking, 7);
});

test('no chip promises sharing, customer-facing pages, accounts, sync or messages (known phrases; the pinned text above is the real guard)', () => {
  const SHARED = /customers? (?:pick|can|see|choose|book)|the customer (?:picks|books)|el cliente (?:elige|reserva)|clientes? pueden|o cliente (?:escolhe|reserva)|clientes podem|pelanggan memilih|müşteri(?:ler)? (?:seçsin|görsün)|khách chọn|khách xem|يختار (?:الزبون|العميل)|share button|botón (?:para )?compartir|botão (?:para )?compartilhar|tombol bagikan|paylaş düğmesi|nút chia sẻ|زر لمشاركة|शेयर बटन|share karne|customer ko bhejne|public link|booking page|sync|log ?in|sign ?in|account|SMS|e-?mail|notification/iu;
  for (const s of sets) for (const c of s.chips) assert.ok(!SHARED.test(c.prompt), `${c.id}: ${c.prompt.match(SHARED)?.[0]}`);
  // the two ledgers (credit book, attendance) keep a debt record in one browser: they offer a copy or print
  for (const c of [...CHIP_LOCALES.hinglish.chips, ...CHIP_LOCALES.hi.chips].filter((x) => /khata|attendance/.test(x.id))) {
    assert.ok(/copy|print|कॉपी|प्रिंट/i.test(c.prompt), `${c.id} offers a copy or print`);
  }
});

test('the pinning test itself fails on the rewrite that used to slip through', () => {
  // the mutant a round-2 review found: en_booking rewritten so a customer books a slot, still ending "It stays on this device."
  const mutant = 'Build a booking page where the customer books a slot for my small business: name, phone number, service, day and time, and a list of bookings. It stays on this device.';
  const approved = JSON.parse(readFileSync(SNAPSHOT, 'utf8')).en.chips.find((c: { id: string }) => c.id === 'en_booking');
  assert.notEqual(mutant, approved.prompt);
  assert.match(mutant, STAYS_HERE.en, 'the old positive rule alone would have accepted it');
  assert.doesNotMatch(mutant, OWNER_ONLY.en, 'the owner-only rule rejects it');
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

test('chipSetsFor: en-IN gets the Hinglish set and the English set; everyone else one set or none', () => {
  const keys = (site: string, langs?: string[]) => chipSetsFor(site, langs).map((c) => c.key);
  assert.deepEqual(keys('en', ['en-IN']), ['hinglish', 'en']);
  assert.deepEqual(keys('en', ['en-IN', 'hi']), ['hinglish', 'en']);
  assert.deepEqual(keys('en', ['hi-Latn']), ['hinglish']);
  assert.deepEqual(keys('en', ['en-US']), ['en']);
  assert.deepEqual(keys('en', ['ar']), ['ar']);
  assert.deepEqual(keys('fr', ['en-IN']), []);
  assert.deepEqual(keys('en', ['ru']), []);
  assert.equal(chipLocaleFor('en', ['en-IN'])?.key, 'hinglish', 'the first set is the primary one');
  assert.equal(chipLocaleFor('en', ['ru']), null);
});
