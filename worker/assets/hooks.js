/* hooks.js - deterministic order, payment and formatting hooks for VibeBuild local-business apps.
 * Added by the platform next to an app that uses it (like vibe.js); the model never writes this file or a wa.me link.
 * Pure browser code: no network call, no storage, no outside request. Everything returns a plain result or throws only on a programming error.
 *
 *   hooks.config.owner()                       -> { ok, digits } | { ok: false, reason: 'owner_number_missing' | 'owner_number_invalid' }
 *   hooks.order.send(order, opts)              -> opens the owner's WhatsApp chat on a tap, or shows a clear message / copy panel; never to any other number
 *   hooks.order.build(order, opts)             -> { ok, text, waText, summarized, totals } (the message, in the owner's language)
 *   hooks.whatsapp.ownerLink(text, opts)       -> { ok, url } | { ok: false, reason, message }
 *   hooks.whatsapp.shareLink(text)             -> wa.me link with no number (the user picks the chat)
 *   hooks.phone.normalize(input, country)      -> { ok, digits, e164, country, warnings } | { ok: false, reason }
 *   hooks.fmt.money(minor, { currency, locale }) / number / date / time / plural / upper / lower / fold
 *   hooks.i18n.t(lang, key) / moreItems(lang, n) / LANGS / KEYS
 *   hooks.events.track(name, props)            -> beacon stub: closed names, bounded props, no network
 * The owner's number and settings come only from window.PACK_CONFIG (pack.config.js, written by the platform).
 * Strings in the language table are machine translated (review: machine).
 */
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : {});
  var VERSION = '1.0.0';
  var MAX_ENCODED = 1500; // spec 2.2: cap on the percent-encoded message in a wa.me link

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function isInt(n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n; }
  function fail(reason, extra) { var r = { ok: false, reason: reason }; if (extra) for (var k in extra) if (has(extra, k)) r[k] = extra[k]; return r; }
  function stripLone(s) {
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) { var d = s.charCodeAt(i + 1); if (d >= 0xdc00 && d <= 0xdfff) { out += s.charAt(i) + s.charAt(i + 1); i++; } }
      else if (c < 0xdc00 || c > 0xdfff) out += s.charAt(i);
    }
    return out;
  }
  // One line of plain text: control characters, bidi overrides and line breaks become spaces; cut without splitting a pair.
  function clean(v, max) {
    var s = stripLone(String(v == null ? '' : v)).replace(TEXT_DROP, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').replace(/^ | $/g, '');
    if (s.length > max) { s = s.slice(0, max); var c = s.charCodeAt(s.length - 1); if (c >= 0xd800 && c <= 0xdbff) s = s.slice(0, -1); s = s.replace(/ $/, ''); }
    return s;
  }
  function cls(codes) { var out = ''; for (var i = 0; i < codes.length; i++) out += String.fromCharCode(codes[i]); return new RegExp('[' + out + ']', 'g'); }
  // direction marks, zero-width characters and the Arabic letter mark that WhatsApp copy-paste leaves in a number
  var INVISIBLE = cls([0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x061c, 0xfeff, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
  // invisible characters that are safe to drop from order text; the joiners U+200C and U+200D are NOT here: they are part of emoji sequences and of Persian, Hindi, Arabic and Bengali words
  var TEXT_DROP = cls([0x200b, 0x200e, 0x200f, 0x061c, 0xfeff, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
  var DASHES = cls([0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212]);
  var FULLWIDTH_PLUS = cls([0xff0b]);
  function foldInput(v) {
    var s = v.replace(INVISIBLE, '').replace(DASHES, '-').replace(FULLWIDTH_PLUS, '+'), out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i), d = -1;
      if (c >= 0x660 && c <= 0x669) d = c - 0x660; else if (c >= 0x6f0 && c <= 0x6f9) d = c - 0x6f0; else if (c >= 0x966 && c <= 0x96f) d = c - 0x966; else if (c >= 0xff10 && c <= 0xff19) d = c - 0xff10;
      out += d >= 0 ? String(d) : s.charAt(i);
    }
    return out;
  }
  function enc(s) { return encodeURIComponent(s).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }); }
  function deepFreeze(o) { if (o && typeof o === 'object') { Object.freeze(o); for (var k in o) if (has(o, k)) deepFreeze(o[k]); } return o; }

  // ------------------------------------------------------------------ config (window.PACK_CONFIG, written by the platform)
  var snapshot = null;
  function snap() {
    if (snapshot) return snapshot;
    var c = W.PACK_CONFIG;
    if (c && typeof c === 'object') { try { snapshot = deepFreeze(JSON.parse(JSON.stringify(c))); } catch (e) { snapshot = deepFreeze({}); } return snapshot; }
    return deepFreeze({}); // not cached: the config script may load after this one
  }
  snap();

  // ------------------------------------------------------------------ language table (machine translated)
  var STR = {
    'en': { newOrder: 'New order', customer: 'Customer', pickup: 'Pickup', delivery: 'Delivery', address: 'Address', note: 'Note', subtotal: 'Subtotal', deliveryFee: 'Delivery fee', total: 'Total', payment: 'Payment',
      missingNumber: 'This shop has not set its WhatsApp number yet, so your order was not sent. Please contact the shop another way.', invalidNumber: 'The WhatsApp number saved for this shop is not valid, so your order was not sent. Please contact the shop another way.', waBlocked: 'WhatsApp could not be opened here.', invalidOrder: 'The order could not be prepared, so it was not sent. Please contact the shop another way.', summarizedNote: 'This order was long, so the shop received a shortened version. Copy the full order below and send it too.',
      copyTitle: 'Copy this order and paste it in WhatsApp', copyButton: 'Copy order', copied: 'Copied', copyManual: 'Select the text and copy it.' },
    'es-419': { newOrder: 'Nuevo pedido', customer: 'Cliente', pickup: 'Recoger en tienda', delivery: 'Entrega a domicilio', address: 'Dirección', note: 'Nota', subtotal: 'Subtotal', deliveryFee: 'Costo de envío', total: 'Total', payment: 'Pago',
      missingNumber: 'Esta tienda aún no ha configurado su número de WhatsApp, así que tu pedido no se envió. Contacta a la tienda por otro medio.', invalidNumber: 'El número de WhatsApp de esta tienda no es válido, así que tu pedido no se envió. Contacta a la tienda por otro medio.', waBlocked: 'No se pudo abrir WhatsApp aquí.', invalidOrder: 'No se pudo preparar el pedido, así que no se envió. Contacta a la tienda por otro medio.', summarizedNote: 'Este pedido era largo, así que la tienda recibió una versión resumida. Copia el pedido completo y envíalo también.',
      copyTitle: 'Copia este pedido y pégalo en WhatsApp', copyButton: 'Copiar pedido', copied: 'Copiado', copyManual: 'Selecciona el texto y cópialo.' },
    'pt-BR': { newOrder: 'Novo pedido', customer: 'Cliente', pickup: 'Retirada', delivery: 'Entrega', address: 'Endereço', note: 'Observação', subtotal: 'Subtotal', deliveryFee: 'Frete', total: 'Total', payment: 'Pagamento',
      missingNumber: 'Esta loja ainda não configurou o número de WhatsApp, então seu pedido não foi enviado. Fale com a loja por outro meio.', invalidNumber: 'O número de WhatsApp desta loja não é válido, então seu pedido não foi enviado. Fale com a loja por outro meio.', waBlocked: 'Não foi possível abrir o WhatsApp aqui.', invalidOrder: 'Não foi possível preparar o pedido, então ele não foi enviado. Fale com a loja por outro meio.', summarizedNote: 'Este pedido era longo, então a loja recebeu uma versão resumida. Copie o pedido completo e envie também.',
      copyTitle: 'Copie este pedido e cole no WhatsApp', copyButton: 'Copiar pedido', copied: 'Copiado', copyManual: 'Selecione o texto e copie.' },
    'hi': { newOrder: 'नया ऑर्डर', customer: 'ग्राहक', pickup: 'दुकान से पिकअप', delivery: 'होम डिलीवरी', address: 'पता', note: 'नोट', subtotal: 'उप-योग', deliveryFee: 'डिलीवरी शुल्क', total: 'कुल', payment: 'भुगतान',
      missingNumber: 'इस दुकान ने अभी अपना WhatsApp नंबर नहीं डाला है, इसलिए आपका ऑर्डर नहीं भेजा गया। कृपया दुकान से किसी और तरीके से संपर्क करें।', invalidNumber: 'इस दुकान का WhatsApp नंबर सही नहीं है, इसलिए आपका ऑर्डर नहीं भेजा गया। कृपया दुकान से किसी और तरीके से संपर्क करें।', waBlocked: 'यहाँ WhatsApp नहीं खुल सका।', invalidOrder: 'ऑर्डर तैयार नहीं हो सका, इसलिए नहीं भेजा गया। कृपया दुकान से किसी और तरीके से संपर्क करें।', summarizedNote: 'यह ऑर्डर लंबा था, इसलिए दुकान को छोटा संस्करण मिला। पूरा ऑर्डर कॉपी करके वह भी भेजें।',
      copyTitle: 'इस ऑर्डर को कॉपी करके WhatsApp में पेस्ट करें', copyButton: 'ऑर्डर कॉपी करें', copied: 'कॉपी हो गया', copyManual: 'टेक्स्ट चुनकर कॉपी करें।' },
    'hi-Latn': { newOrder: 'Naya order', customer: 'Customer', pickup: 'Dukaan se pickup', delivery: 'Home delivery', address: 'Pata', note: 'Note', subtotal: 'Subtotal', deliveryFee: 'Delivery charge', total: 'Total', payment: 'Payment',
      missingNumber: 'Is dukaan ne abhi apna WhatsApp number nahi daala hai, isliye aapka order nahi bheja gaya. Kripya dukaan se kisi aur tareeke se sampark karein.', invalidNumber: 'Is dukaan ka WhatsApp number sahi nahi hai, isliye aapka order nahi bheja gaya. Kripya dukaan se kisi aur tareeke se sampark karein.', waBlocked: 'Yahan WhatsApp nahi khul saka.', invalidOrder: 'Order taiyaar nahi ho saka, isliye nahi bheja gaya. Kripya dukaan se kisi aur tareeke se sampark karein.', summarizedNote: 'Yeh order lamba tha, isliye dukaan ko chhota version mila. Poora order copy karke woh bhi bhejein.',
      copyTitle: 'Is order ko copy karke WhatsApp mein paste karein', copyButton: 'Order copy karein', copied: 'Copy ho gaya', copyManual: 'Text select karke copy karein.' },
    'id': { newOrder: 'Pesanan baru', customer: 'Pelanggan', pickup: 'Ambil di toko', delivery: 'Antar', address: 'Alamat', note: 'Catatan', subtotal: 'Subtotal', deliveryFee: 'Ongkir', total: 'Total', payment: 'Pembayaran',
      missingNumber: 'Toko ini belum mengatur nomor WhatsApp, jadi pesananmu tidak terkirim. Hubungi toko lewat cara lain.', invalidNumber: 'Nomor WhatsApp toko ini tidak valid, jadi pesananmu tidak terkirim. Hubungi toko lewat cara lain.', waBlocked: 'WhatsApp tidak bisa dibuka di sini.', invalidOrder: 'Pesanan tidak bisa disiapkan, jadi tidak terkirim. Hubungi toko lewat cara lain.', summarizedNote: 'Pesanan ini panjang, jadi toko menerima versi ringkas. Salin pesanan lengkap di bawah dan kirim juga.',
      copyTitle: 'Salin pesanan ini dan tempel di WhatsApp', copyButton: 'Salin pesanan', copied: 'Tersalin', copyManual: 'Pilih teks lalu salin.' },
    'ar': { newOrder: 'طلب جديد', customer: 'العميل', pickup: 'استلام من المحل', delivery: 'توصيل', address: 'العنوان', note: 'ملاحظة', subtotal: 'المجموع الفرعي', deliveryFee: 'رسوم التوصيل', total: 'الإجمالي', payment: 'الدفع',
      missingNumber: 'لم يضبط هذا المتجر رقم واتساب بعد، لذلك لم يُرسل طلبك. يرجى التواصل مع المتجر بطريقة أخرى.', invalidNumber: 'رقم واتساب الخاص بهذا المتجر غير صالح، لذلك لم يُرسل طلبك. يرجى التواصل مع المتجر بطريقة أخرى.', waBlocked: 'تعذر فتح واتساب هنا.', invalidOrder: 'تعذر تجهيز الطلب، لذلك لم يُرسل. يرجى التواصل مع المتجر بطريقة أخرى.', summarizedNote: 'كان الطلب طويلاً، لذلك استلم المتجر نسخة مختصرة. انسخ الطلب الكامل أدناه وأرسله أيضاً.',
      copyTitle: 'انسخ هذا الطلب والصقه في واتساب', copyButton: 'نسخ الطلب', copied: 'تم النسخ', copyManual: 'حدد النص وانسخه.' },
    'tr': { newOrder: 'Yeni sipariş', customer: 'Müşteri', pickup: 'Gel-al', delivery: 'Teslimat', address: 'Adres', note: 'Not', subtotal: 'Ara toplam', deliveryFee: 'Teslimat ücreti', total: 'Toplam', payment: 'Ödeme',
      missingNumber: 'Bu mağaza henüz WhatsApp numarasını ayarlamadı, bu yüzden siparişiniz gönderilmedi. Lütfen mağazayla başka bir yolla iletişime geçin.', invalidNumber: 'Bu mağazanın WhatsApp numarası geçerli değil, bu yüzden siparişiniz gönderilmedi. Lütfen mağazayla başka bir yolla iletişime geçin.', waBlocked: 'WhatsApp burada açılamadı.', invalidOrder: 'Sipariş hazırlanamadı, bu yüzden gönderilmedi. Lütfen mağazayla başka bir yolla iletişime geçin.', summarizedNote: 'Bu sipariş uzundu, bu yüzden mağazaya kısaltılmış hâli gitti. Aşağıdaki tam siparişi kopyalayıp onu da gönderin.',
      copyTitle: 'Bu siparişi kopyalayıp WhatsApp\'a yapıştırın', copyButton: 'Siparişi kopyala', copied: 'Kopyalandı', copyManual: 'Metni seçip kopyalayın.' }
  };
  // "+N more items" per language and plural category
  var MORE = {
    'en': { one: '+{n} more item', other: '+{n} more items' },
    'es-419': { one: '+{n} artículo más', other: '+{n} artículos más' },
    'pt-BR': { one: '+{n} item a mais', other: '+{n} itens a mais' },
    'hi': { other: '+{n} और आइटम' },
    'hi-Latn': { other: '+{n} aur items' },
    'id': { other: '+{n} item lainnya' },
    'ar': { one: '+{n} صنف آخر', two: '+{n} صنفان آخران', few: '+{n} أصناف أخرى', many: '+{n} صنفاً آخر', other: '+{n} صنف آخر' },
    'tr': { other: '+{n} ürün daha' }
  };
  var LOCALES = { 'en': 'en-US', 'es-419': 'es-MX', 'pt-BR': 'pt-BR', 'hi': 'hi-IN', 'hi-Latn': 'en-IN', 'id': 'id-ID', 'ar': 'ar-SA', 'tr': 'tr-TR' };
  var LANGS = Object.keys(STR);
  var KEYS = Object.keys(STR.en);
  function resolveLang(lang) {
    if (typeof lang !== 'string') return 'en';
    if (has(STR, lang)) return lang;
    var base = lang.split(/[-_]/)[0].toLowerCase();
    if (lang.toLowerCase() === 'hi-latn') return 'hi-Latn';
    var map = { es: 'es-419', pt: 'pt-BR', hi: 'hi', id: 'id', ar: 'ar', tr: 'tr', en: 'en' };
    return has(map, base) ? map[base] : 'en';
  }
  function t(lang, key) { var l = STR[resolveLang(lang)]; return has(l, key) ? l[key] : ''; }
  function defaultLang() { var c = snap(); return typeof c.lang === 'string' ? c.lang : 'en'; }
  function moreItems(lang, n) {
    var l = resolveLang(lang), forms = MORE[l], cat = 'other';
    try { cat = new Intl.PluralRules(l === 'hi-Latn' ? 'en' : l).select(n); } catch (e) { cat = 'other'; }
    return (has(forms, cat) ? forms[cat] : forms.other).replace('{n}', String(n));
  }

  // ------------------------------------------------------------------ phone numbers (spec 3.3)
  // nsn = national significant number shapes (after dropping a trunk 0). Landlines are not accepted except where a shape says so.
  var COUNTRIES = {
    BR: { cc: '55', shapes: [{ len: 10 }, { len: 11 }], mobile: /^\d{2}9\d{8}$/ },
    MX: { cc: '52', shapes: [{ len: 10 }, { len: 11, lead: '1', warn: 'mobile_prefix_unverified' }] },
    AR: { cc: '54', shapes: [{ len: 10, warn: 'mobile_prefix_unverified' }, { len: 11, lead: '9', warn: 'mobile_prefix_unverified' }] },
    CO: { cc: '57', shapes: [{ len: 10 }], mobile: /^3\d{9}$/ },
    CL: { cc: '56', shapes: [{ len: 9 }], mobile: /^9\d{8}$/ },
    PE: { cc: '51', shapes: [{ len: 9 }], mobile: /^9\d{8}$/ },
    IN: { cc: '91', shapes: [{ len: 10 }], mobile: /^[6-9]\d{9}$/ },
    ID: { cc: '62', shapes: [{ len: 9 }, { len: 10 }, { len: 11 }, { len: 12 }], mobile: /^8\d{8,11}$/ },
    EG: { cc: '20', shapes: [{ len: 10 }], mobile: /^1[0125]\d{8}$/ },
    SA: { cc: '966', shapes: [{ len: 9 }], mobile: /^5\d{8}$/ },
    AE: { cc: '971', shapes: [{ len: 9 }], mobile: /^5\d{8}$/ },
    MA: { cc: '212', shapes: [{ len: 9 }], mobile: /^[67]\d{8}$/ },
    TR: { cc: '90', shapes: [{ len: 10 }], mobile: /^5\d{9}$/ },
    VN: { cc: '84', shapes: [{ len: 9 }], mobile: /^[35789]\d{8}$/ },
    PK: { cc: '92', shapes: [{ len: 10 }], mobile: /^3\d{9}$/ },
    KE: { cc: '254', shapes: [{ len: 9 }], mobile: /^[17]\d{8}$/ },
    NG: { cc: '234', shapes: [{ len: 10 }], mobile: /^[789]\d{9}$/ },
    PH: { cc: '63', shapes: [{ len: 10 }], mobile: /^9\d{9}$/ }
  };
  function shapeOf(c, nsn) {
    for (var i = 0; i < c.shapes.length; i++) { var s = c.shapes[i]; if (s.len === nsn.length && (!s.lead || nsn.charAt(0) === s.lead)) return s; }
    return null;
  }
  function lenReason(c, nsn) {
    var min = 99, max = 0;
    for (var i = 0; i < c.shapes.length; i++) { min = Math.min(min, c.shapes[i].len); max = Math.max(max, c.shapes[i].len); }
    return nsn.length < min ? 'too_short' : nsn.length > max ? 'too_long' : 'bad_format';
  }
  function countryOk(code, nsn, extraWarnings) {
    var c = COUNTRIES[code], shape = shapeOf(c, nsn);
    if (!shape) return fail(lenReason(c, nsn));
    var w = extraWarnings.slice();
    if (shape.warn && w.indexOf(shape.warn) < 0) w.push(shape.warn);
    if (c.mobile && !c.mobile.test(nsn)) w.push('not_mobile_pattern');
    var digits = c.cc + nsn;
    return { ok: true, digits: digits, e164: '+' + digits, country: code, warnings: w };
  }
  function fromInternational(digits, country) {
    if (digits.charAt(0) === '0') return fail('bad_country_code');
    var found = null, code;
    for (code in COUNTRIES) if (has(COUNTRIES, code) && digits.indexOf(COUNTRIES[code].cc) === 0 && (!found || COUNTRIES[code].cc.length > COUNTRIES[found].cc.length)) found = code;
    if (found) {
      var rest = digits.slice(COUNTRIES[found].cc.length);
      if (rest.charAt(0) === '0') rest = rest.slice(1); // "+55 (0) 11 ..." : the trunk 0 typed inside an international number
      return countryOk(found, rest, country && country !== found ? ['country_differs'] : []);
    }
    if (digits.length < 8) return fail('too_short');
    if (digits.length > 15) return fail('too_long');
    return { ok: true, digits: digits, e164: '+' + digits, country: null, warnings: [] };
  }
  function normalize(input, country) {
    country = typeof country === 'string' ? country.toUpperCase() : null;
    if (typeof input === 'number' && isFinite(input)) input = String(input);
    if (typeof input !== 'string') return fail('empty');
    var s = foldInput(input).replace(/^[\s ]+|[\s ]+$/g, '');
    if (!s) return fail('empty');
    if (/[^\d\s ()+.\-]/.test(s) || s.indexOf('+', 1) > 0) return fail('bad_chars');
    var digits = s.replace(/\D/g, '');
    if (!digits) return fail('empty');
    var intl = s.charAt(0) === '+';
    if (!intl && digits.slice(0, 2) === '00') { intl = true; digits = digits.slice(2); }
    if (intl) return fromInternational(digits, country || null);
    if (!country) return fail('country_required');
    if (!has(COUNTRIES, country)) return fail('unsupported_country');
    var c = COUNTRIES[country];
    if (country === 'MX') { // abolished 2019 mobile prefixes 044/045 and the 01 long-distance prefix
      var old = /^04[45](\d{10})$/.exec(digits) || /^01(\d{10})$/.exec(digits);
      if (old) return countryOk('MX', old[1], ['legacy_prefix_dropped']);
    }
    var natA = digits.charAt(0) === '0' ? digits.slice(1) : digits;
    var okA = !!shapeOf(c, natA);
    var restB = '', okB = false;
    if (digits.indexOf(c.cc) === 0) { restB = digits.slice(c.cc.length); if (restB.charAt(0) === '0') restB = restB.slice(1); okB = !!shapeOf(c, restB); }
    if (okA && okB) return c.mobile && c.mobile.test(restB) && !c.mobile.test(natA) ? countryOk(country, restB, []) : countryOk(country, natA, []);
    if (okB) return countryOk(country, restB, []);
    if (country === 'AR' && natA.length === 12) { // domestic mobile form: area code (2-4 digits) + 15 + number, written as +54 9 area number
      for (var L = 2; L <= 4; L++) if (natA.slice(L, L + 2) === '15') return countryOk('AR', '9' + natA.slice(0, L) + natA.slice(L + 2), ['mobile_prefix_unverified']);
    }
    return countryOk(country, natA, []);
  }

  // ------------------------------------------------------------------ formatting
  var fmtCache = {};
  // A locale tag that Intl accepts (underscores read as hyphens), else null: a bad tag from a model must never throw in a tap handler.
  function safeLocale(l) {
    if (typeof l !== 'string') return null;
    l = l.replace(/_/g, '-');
    try { new Intl.NumberFormat(l); return l; } catch (e) { return null; }
  }
  function localeFor(o) {
    var l = safeLocale(o && o.locale) || safeLocale(snap().locale) || LOCALES[resolveLang((o && o.lang) || defaultLang())] || 'en-US';
    if (l.indexOf('-u-') < 0 && /^ar(-|$)/.test(l)) l += (o && o.arabicDigits) ? '-u-nu-arab' : '-u-nu-latn';
    return l;
  }
  function nf(locale, opts) {
    var key = 'n|' + locale + '|' + JSON.stringify(opts);
    return fmtCache[key] || (fmtCache[key] = new Intl.NumberFormat(locale, opts));
  }
  function minorDigits(currency) {
    var pinned = snap().currency_digits;
    if (pinned && has(pinned, currency) && isInt(pinned[currency]) && pinned[currency] >= 0 && pinned[currency] <= 4) return pinned[currency];
    try { return new Intl.NumberFormat('en', { style: 'currency', currency: currency }).resolvedOptions().maximumFractionDigits; } catch (e) { return 2; }
  }
  function money(minor, o) {
    o = o || {};
    if (!isInt(minor) || minor < 0) throw new TypeError('money: the amount must be a non-negative integer in minor units');
    if (typeof o.currency !== 'string' || !/^[A-Z]{3}$/.test(o.currency)) throw new TypeError('money: currency must be a 3-letter code such as "USD"');
    var d = minorDigits(o.currency);
    return nf(localeFor(o), { style: 'currency', currency: o.currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(minor / Math.pow(10, d));
  }
  function number(n, o) {
    o = o || {};
    var opts = {};
    for (var k in o) if (has(o, k) && k !== 'locale' && k !== 'lang' && k !== 'arabicDigits') opts[k] = o[k];
    return nf(localeFor(o), opts).format(n);
  }
  function dateParts(d, o, defaults) {
    if (!(d instanceof Date) || isNaN(d.getTime())) throw new TypeError('date: expected a valid Date');
    var opts = {};
    for (var k in defaults) if (has(defaults, k)) opts[k] = defaults[k];
    if (o.dateStyle) opts.dateStyle = o.dateStyle;
    if (o.timeStyle) opts.timeStyle = o.timeStyle;
    if (o.timeZone) opts.timeZone = o.timeZone;
    try { return new Intl.DateTimeFormat(localeFor(o), opts).format(d); } catch (e) { if (e instanceof RangeError) throw new RangeError('date: unknown time zone or option'); throw e; }
  }
  function date(d, o) { o = o || {}; return dateParts(d, o, o.dateStyle || o.timeStyle ? {} : { dateStyle: 'medium' }); }
  function time(d, o) { o = o || {}; return dateParts(d, o, o.dateStyle || o.timeStyle ? {} : { timeStyle: 'short' }); }
  function plural(lang, n, forms) {
    var cat = 'other';
    try { cat = new Intl.PluralRules(lang).select(n); } catch (e) { cat = 'other'; }
    return has(forms, cat) && forms[cat] != null ? forms[cat] : forms.other;
  }
  function upper(s, lang) { return String(s).toLocaleUpperCase(lang); }
  function lower(s, lang) { return String(s).toLocaleLowerCase(lang); }
  function fold(s, lang) { return lower(s, lang).replace(/ı/g, 'i').normalize('NFD').replace(/[̀-ͯ]/g, ''); }

  // ------------------------------------------------------------------ events (beacon stub: no network)
  var SLUG = /^[a-z][a-z0-9-]{0,31}$/;
  var HOOK_ENUM = ['order.whatsapp'];
  var CODE_ENUM = ['blocked', 'missing_number', 'invalid_number', 'bad_config', 'invalid_payload', 'not_allowed', 'copy_failed', 'invalid_order'];
  var EVENTS = {
    order_tapped: { pack: 'slug', is_owner_device: 'bool' },
    pack_hook_error: { pack: 'slug', hook: HOOK_ENUM, code: CODE_ENUM }
  };
  var queue = [];
  var reported = {};
  function track(name, props) {
    if (typeof name !== 'string' || !has(EVENTS, name)) return false;
    var spec = EVENTS[name], out = {}, k, v;
    props = props && typeof props === 'object' ? props : {};
    for (k in spec) {
      if (!has(spec, k) || !has(props, k)) continue;
      v = props[k];
      if (spec[k] === 'slug') { if (typeof v !== 'string' || !SLUG.test(v)) return false; }
      else if (spec[k] === 'bool') { if (typeof v !== 'boolean') return false; }
      else if (spec[k].indexOf(v) < 0) return false;
      out[k] = v;
    }
    if (!has(out, 'pack')) return false;
    if (typeof W.PACK_BEACON === 'function') { try { W.PACK_BEACON(name, out); } catch (e) { /* a broken beacon never breaks the app */ } }
    else { queue.push({ name: name, props: out }); if (queue.length > 20) queue.shift(); }
    return true;
  }
  function packSlug() { var p = snap().pack; return typeof p === 'string' && SLUG.test(p) ? p : 'unknown'; }
  function hookError(hook, code) {
    var key = hook + '|' + code;
    if (has(reported, key)) return;
    reported[key] = true;
    track('pack_hook_error', { pack: packSlug(), hook: hook, code: code });
  }

  // ------------------------------------------------------------------ opening links and the copy panel
  function openUrl(url) {
    try { var w = W.open(url, '_blank'); if (w) { try { w.opener = null; } catch (e) { /* ignore */ } return true; } } catch (e) { /* fall through */ }
    try { W.location.assign(url); return true; } catch (e) { return false; }
  }
  var lastPanel = null;
  function showFallback(lang, message, text, opts) {
    if (typeof document === 'undefined' || !document.body) return null;
    if (lastPanel) { try { lastPanel.remove(); } catch (e) { /* ignore */ } }
    var el = function (tag) { return document.createElement(tag); };
    var box = el('div'), msg = el('p'), title = el('p'), ta = el('textarea'), btn = el('button'), status = el('p');
    box.setAttribute('role', 'alert'); box.setAttribute('data-pack-hook', 'fallback');
    box.style.border = '2px solid #b45309'; box.style.padding = '12px'; box.style.margin = '12px 0'; box.style.background = '#fff7ed'; box.style.color = '#1f2937';
    msg.textContent = message || '';
    if (text) {
      title.textContent = t(lang, 'copyTitle');
      ta.value = text; ta.setAttribute('readonly', 'readonly'); ta.setAttribute('rows', '8'); ta.style.width = '100%';
      btn.setAttribute('type', 'button'); btn.textContent = t(lang, 'copyButton');
      var manual = function () { try { ta.select(); if (document.execCommand) document.execCommand('copy'); } catch (e) { /* ignore */ } status.textContent = t(lang, 'copyManual'); };
      btn.addEventListener('click', function () {
        try { if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function () { status.textContent = t(lang, 'copied'); }, manual); } catch (e) { /* fall through */ }
        manual();
        return Promise.resolve();
      });
    }
    box.appendChild(msg);
    if (text) { box.appendChild(title); box.appendChild(ta); box.appendChild(btn); }
    box.appendChild(status);
    var anchor = opts && opts.anchor;
    if (anchor && anchor.parentNode && typeof anchor.parentNode.insertBefore === 'function') anchor.parentNode.insertBefore(box, anchor.nextSibling || null);
    else document.body.appendChild(box);
    box.setAttribute('tabindex', '-1');
    try { box.scrollIntoView({ block: 'center' }); } catch (e) { try { box.scrollIntoView(); } catch (e2) { /* ignore */ } }
    try { box.focus(); } catch (e) { /* ignore */ }
    lastPanel = box;
    return box;
  }

  // ------------------------------------------------------------------ WhatsApp
  function textOk(text, max) { return typeof text === 'string' && enc(stripLone(text)).length <= max; }
  function capOf(n) { return isInt(n) && n > 0 ? Math.min(n, MAX_ENCODED) : MAX_ENCODED; }
  // The only recipient is the owner number normalised once from PACK_CONFIG: there is no function that takes a number.
  function ownerUrl(digits, text, maxEncoded) {
    if (typeof text !== 'string') text = String(text == null ? '' : text);
    if (!textOk(text, capOf(maxEncoded))) return fail('text_too_long');
    return { ok: true, url: 'https://wa.me/' + digits + '?text=' + enc(stripLone(text)), digits: digits };
  }
  var config = {
    get: function () { return snap(); },
    owner: function () {
      var c = snap(), o = c.owner;
      var n = o && typeof o === 'object' ? o.whatsapp : null;
      if (n == null || n === '') return fail('owner_number_missing');
      if (typeof n !== 'string') return fail('owner_number_invalid');
      var r = normalize(n, typeof o.country === 'string' ? o.country : null);
      return r.ok ? { ok: true, digits: r.digits } : fail('owner_number_invalid');
    },
    payments: function () { var p = snap().payments; return Array.isArray(p) ? p.slice() : []; },
    linkHosts: function () { var h = snap().link_hosts; return Array.isArray(h) ? h.slice() : []; }
  };
  function ownerLink(text, o) {
    o = o || {};
    var owner = config.owner();
    if (!owner.ok) return fail(owner.reason, { message: t(o.lang || defaultLang(), owner.reason === 'owner_number_missing' ? 'missingNumber' : 'invalidNumber') });
    return ownerUrl(owner.digits, text, o.maxEncoded);
  }
  function shareLink(text) {
    text = String(text == null ? '' : text);
    if (!textOk(text, MAX_ENCODED)) return fail('text_too_long');
    return { ok: true, url: 'https://wa.me/?text=' + enc(stripLone(text)) };
  }

  // ------------------------------------------------------------------ order message
  var CODE_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function newCode(rand, nowMs) {
    rand = typeof rand === 'function' ? rand : Math.random;
    var n = (isInt(nowMs) ? nowMs : Date.now()) % 46656, s = '';
    for (var i = 0; i < 3; i++) { s = CODE_ALPHABET.charAt(n % 36) + s; n = Math.floor(n / 36); }
    for (var j = 0; j < 3; j++) s += CODE_ALPHABET.charAt(Math.floor(rand() * 36) % 36);
    return s;
  }
  function build(order, opts) {
    opts = opts || {};
    if (!order || typeof order !== 'object') return fail('empty_order');
    var cfg = snap();
    var lang = resolveLang(order.lang || opts.lang || cfg.lang);
    var locale = order.locale || opts.locale || cfg.locale || LOCALES[lang];
    var currency = order.currency || cfg.currency;
    if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return fail('bad_currency');
    if (!Array.isArray(order.items) || !order.items.length) return fail('empty_order');
    if (order.items.length > 200) return fail('too_many_items');
    var code = order.code == null || order.code === '' ? '' : String(order.code);
    if (code && !/^[A-Za-z0-9-]{1,12}$/.test(code)) return fail('bad_code');
    var delivery = order.mode === 'delivery';
    var feeMinor = order.deliveryMinor == null ? 0 : order.deliveryMinor;
    if (!isInt(feeMinor) || feeMinor < 0 || feeMinor > 999999999) return fail('bad_amount');
    if (!delivery) feeMinor = 0;
    var items = [], subtotal = 0, i;
    for (i = 0; i < order.items.length; i++) {
      var it = order.items[i], name = it && clean(it.name, 60);
      if (!it || !name || !isInt(it.qty) || it.qty < 1 || it.qty > 999 || !isInt(it.unitMinor) || it.unitMinor < 0 || it.unitMinor > 999999999) return fail('bad_item');
      var line = it.qty * it.unitMinor, opt = [];
      if (Array.isArray(it.options)) for (var j = 0; j < it.options.length && opt.length < 5; j++) { var oo = clean(it.options[j], 30); if (oo) opt.push(oo); }
      subtotal += line;
      items.push({ qty: it.qty, name: name, opt: opt, line: line });
    }
    var total = subtotal + feeMinor;
    var m = function (minor) { return money(minor, { currency: currency, locale: locale, lang: lang }); };
    var customer = order.customer && clean(order.customer.name, 60);
    var address = delivery ? clean(order.address, 200) : '';
    var note = clean(order.note, 200), pay = clean(order.payment, 60);
    var itemLine = function (x) { return x.qty + ' x ' + x.name + (x.opt.length ? ' (' + x.opt.join(', ') + ')' : '') + ' - ' + m(x.line); };
    var head = t(lang, 'newOrder') + (code ? ' ' + code : '');
    var render = function (shown, full) {
      var L = [head];
      if (customer) L.push(t(lang, 'customer') + ': ' + customer);
      L.push(t(lang, delivery ? 'delivery' : 'pickup'));
      if (address && full) L.push(t(lang, 'address') + ': ' + address);
      L.push('');
      for (var k = 0; k < shown; k++) L.push(itemLine(items[k]));
      if (shown < items.length) L.push(moreItems(lang, items.length - shown));
      L.push('');
      L.push(t(lang, 'subtotal') + ': ' + m(subtotal));
      if (delivery) L.push(t(lang, 'deliveryFee') + ': ' + m(feeMinor));
      L.push(t(lang, 'total') + ': ' + m(total));
      if (pay && full) L.push(t(lang, 'payment') + ': ' + pay);
      if (note && full) L.push(t(lang, 'note') + ': ' + note);
      return L.join('\n');
    };
    var text = render(items.length, true), waText = text, summarized = false;
    var max = capOf(opts.maxEncoded);
    if (!textOk(text, max)) {
      summarized = true;
      var found = false;
      for (var shown = items.length - 1; shown >= 0 && !found; shown--) { var cand = render(shown, true); if (textOk(cand, max)) { waText = cand; found = true; } }
      for (shown = items.length - 1; shown >= 0 && !found; shown--) { cand = render(shown, false); if (textOk(cand, max)) { waText = cand; found = true; } }
      if (!found) waText = head + '\n' + t(lang, 'total') + ': ' + m(total);
    }
    return { ok: true, text: text, waText: waText, summarized: summarized, totals: { subtotalMinor: subtotal, deliveryMinor: feeMinor, totalMinor: total }, lang: lang, locale: locale };
  }
  // Best-effort plain text for the copy box when the order is not valid enough to price: names and quantities only, nothing trusted.
  function fallbackText(order, lang) {
    var L = [t(lang, 'newOrder')];
    try {
      if (order && typeof order === 'object') {
        var c = order.customer && clean(order.customer.name, 60);
        if (c) L.push(t(lang, 'customer') + ': ' + c);
        var items = Array.isArray(order.items) ? order.items.slice(0, 200) : [];
        for (var i = 0; i < items.length; i++) { var it = items[i], n = it && clean(it.name, 60); if (n) L.push(clean(it.qty, 6) + ' x ' + n); }
        var a = clean(order.address, 200), no = clean(order.note, 200);
        if (a) L.push(t(lang, 'address') + ': ' + a);
        if (no) L.push(t(lang, 'note') + ': ' + no);
      }
    } catch (e) { /* the heading alone is still better than nothing */ }
    return L.length > 1 ? L.join('\n') : '';
  }
  function send(order, opts) {
    opts = opts || {};
    var lang = 'en';
    try {
      lang = resolveLang((order && order.lang) || opts.lang || snap().lang);
      var b = build(order, opts);
      if (!b.ok) return failOrder(lang, order, opts, b.reason);
      var link = ownerLink(b.waText, { lang: b.lang, maxEncoded: opts.maxEncoded });
      if (!link.ok) {
        showFallback(b.lang, link.message || t(b.lang, 'waBlocked'), b.text, opts);
        hookError('order.whatsapp', link.reason === 'owner_number_invalid' ? 'invalid_number' : link.reason === 'owner_number_missing' ? 'missing_number' : 'invalid_payload');
        return { ok: false, mode: 'missing_number', reason: link.reason, message: link.message, text: b.text };
      }
      if (openUrl(link.url)) {
        track('order_tapped', { pack: packSlug(), is_owner_device: false });
        if (b.summarized) showFallback(b.lang, t(b.lang, 'summarizedNote'), b.text, opts);
        return { ok: true, mode: 'whatsapp', url: link.url, text: b.text, summarized: b.summarized };
      }
      showFallback(b.lang, t(b.lang, 'waBlocked'), b.text, opts);
      hookError('order.whatsapp', 'blocked');
      return { ok: false, mode: 'copy', reason: 'blocked', text: b.text };
    } catch (e) {
      return failOrder(lang, order, opts, 'exception');
    }
  }
  // An order that cannot be sent is never dropped silently: say so, and offer whatever can be copied.
  function failOrder(lang, order, opts, reason) {
    var text = '', message = t(lang, 'invalidOrder');
    try { text = fallbackText(order, lang); } catch (e) { text = ''; }
    try { showFallback(lang, message, text, opts); hookError('order.whatsapp', 'invalid_order'); } catch (e) { /* no DOM: the return value still says what happened */ }
    return { ok: false, mode: reason === 'exception' ? 'error' : 'invalid_order', reason: reason, message: message, text: text };
  }

  deepFreeze(COUNTRIES); deepFreeze(STR); deepFreeze(MORE); deepFreeze(LOCALES); deepFreeze(LANGS); deepFreeze(KEYS);
  var api = {
    version: VERSION,
    config: config,
    phone: { normalize: normalize, COUNTRIES: COUNTRIES },
    whatsapp: { ownerLink: ownerLink, shareLink: shareLink },
    order: { build: build, send: send, newCode: newCode },
    fmt: { money: money, number: number, date: date, time: time, plural: plural, upper: upper, lower: lower, fold: fold, minorDigits: minorDigits },
    i18n: { t: t, moreItems: moreItems, LANGS: LANGS, KEYS: KEYS },
    ui: { showFallback: showFallback },
    events: { track: track, queued: function () { return queue.length; } }
  };
  for (var ns in api) if (has(api, ns) && api[ns] && typeof api[ns] === 'object') Object.freeze(api[ns]);
  W.hooks = Object.freeze(api);
})();
