/* hooks-pay.js - UNUSED, NOT WIRED.
 * Payment helpers (UPI link, Pix copy-and-paste payload, bank-transfer block, payment image block, allowlisted link-out) written before the
 * 2026-11-29 scope change that limited this work to WhatsApp orders. Nothing loads this file: it is not injected by lib/packhooks.js, not in the
 * rules block, and not looked at by the static checks. It is kept, with its tests (test/packs/pay.test.mjs), so the work is not lost if the
 * payment packs are ever approved. Load order if it is ever wired: hooks.js first, then this file (it adds hooks.pay and hooks.qr).
 * Verified against: the BCB Pix manual example (CRC 1D3D), the CRC-16/CCITT-FALSE check value (29B1), 22 payloads from an independent Python
 * implementation, and the published IBAN registry / Banxico CLABE examples. Not verified: acceptance by any real bank or UPI app.
 * Strings are machine translated (review: machine). There is no QR encoder: hooks.qr.available is false.
 */
(function () {
  'use strict';
  var W = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : {});
  var H = W.hooks;
  if (!H || !H.fmt) return; // hooks.js must be loaded first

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
  function clean(v, max) {
    var s = stripLone(String(v == null ? '' : v)).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').replace(/^ | $/g, '');
    if (s.length > max) { s = s.slice(0, max); var c = s.charCodeAt(s.length - 1); if (c >= 0xd800 && c <= 0xdbff) s = s.slice(0, -1); s = s.replace(/ $/, ''); }
    return s;
  }
  function enc(s) { return encodeURIComponent(s).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }); }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function ascii(s) { return stripLone(String(s)).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, ''); }
  function openUrl(url) {
    try { var w = W.open(url, '_blank'); if (w) return true; } catch (e) { /* fall through */ }
    try { W.location.assign(url); return true; } catch (e) { return false; }
  }

  var PAY_STR = {
    "en": {"bank": "Bank", "holder": "Account holder", "accountNumber": "Account number", "iban": "IBAN", "clabe": "CLABE", "reference": "Reference", "amount": "Amount", "bankNote": "The account format looks right. It has not been checked with the bank.", "disclaimer": "Payment goes straight to the shop owner. VibeBuild is not part of this payment."},
    "es-419": {"bank": "Banco", "holder": "Titular", "accountNumber": "Número de cuenta", "iban": "IBAN", "clabe": "CLABE", "reference": "Referencia", "amount": "Monto", "bankNote": "El formato de la cuenta parece correcto. No se ha verificado con el banco.", "disclaimer": "El pago va directo al dueño de la tienda. VibeBuild no participa en este pago."},
    "pt-BR": {"bank": "Banco", "holder": "Titular", "accountNumber": "Número da conta", "iban": "IBAN", "clabe": "CLABE", "reference": "Referência", "amount": "Valor", "bankNote": "O formato da conta parece correto. Não foi verificado com o banco.", "disclaimer": "O pagamento vai direto para o dono da loja. O VibeBuild não participa deste pagamento."},
    "hi": {"bank": "बैंक", "holder": "खाताधारक", "accountNumber": "खाता संख्या", "iban": "IBAN", "clabe": "CLABE", "reference": "संदर्भ", "amount": "राशि", "bankNote": "खाते का फ़ॉर्मेट सही लगता है। बैंक से जाँचा नहीं गया है।", "disclaimer": "भुगतान सीधे दुकान के मालिक को जाता है। VibeBuild इस भुगतान में शामिल नहीं है।"},
    "hi-Latn": {"bank": "Bank", "holder": "Khaatadhaarak", "accountNumber": "Khaata number", "iban": "IBAN", "clabe": "CLABE", "reference": "Reference", "amount": "Amount", "bankNote": "Account ka format sahi lagta hai. Bank se check nahi kiya gaya hai.", "disclaimer": "Payment seedha dukaan ke maalik ko jaata hai. VibeBuild is payment mein shaamil nahi hai."},
    "id": {"bank": "Bank", "holder": "Nama pemilik rekening", "accountNumber": "Nomor rekening", "iban": "IBAN", "clabe": "CLABE", "reference": "Referensi", "amount": "Jumlah", "bankNote": "Format rekening tampak benar. Belum diperiksa dengan bank.", "disclaimer": "Pembayaran langsung ke pemilik toko. VibeBuild tidak terlibat dalam pembayaran ini."},
    "ar": {"bank": "البنك", "holder": "اسم صاحب الحساب", "accountNumber": "رقم الحساب", "iban": "IBAN", "clabe": "CLABE", "reference": "المرجع", "amount": "المبلغ", "bankNote": "يبدو تنسيق الحساب صحيحاً. لم يتم التحقق منه مع البنك.", "disclaimer": "يذهب الدفع مباشرة إلى صاحب المتجر. VibeBuild ليس طرفاً في هذه العملية."},
    "tr": {"bank": "Banka", "holder": "Hesap sahibi", "accountNumber": "Hesap numarası", "iban": "IBAN", "clabe": "CLABE", "reference": "Açıklama", "amount": "Tutar", "bankNote": "Hesap formatı doğru görünüyor. Banka ile doğrulanmadı.", "disclaimer": "Ödeme doğrudan mağaza sahibine gider. VibeBuild bu ödemenin tarafı değildir."}
  };
  function resolveLang(lang) {
    if (typeof lang !== 'string') return 'en';
    if (has(PAY_STR, lang)) return lang;
    if (lang.toLowerCase() === 'hi-latn') return 'hi-Latn';
    var map = { es: 'es-419', pt: 'pt-BR', hi: 'hi', id: 'id', ar: 'ar', tr: 'tr', en: 'en' };
    var base = lang.split(/[-_]/)[0].toLowerCase();
    return has(map, base) ? map[base] : 'en';
  }
  function t(lang, key) { var l = PAY_STR[resolveLang(lang)]; return has(l, key) ? l[key] : ''; }
  function defaultLang() { var c = H.config.get(); return typeof c.lang === 'string' ? c.lang : 'en'; }

  // ------------------------------------------------------------------ payments
  var pix = (function () {
    function crc16(s) {
      var crc = 0xffff;
      for (var i = 0; i < s.length; i++) {
        crc ^= (s.charCodeAt(i) & 0xff) << 8;
        for (var b = 0; b < 8; b++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
      var h = crc.toString(16).toUpperCase();
      return '0000'.slice(h.length) + h;
    }
    function tlv(tag, value) { return tag + (value.length < 10 ? '0' : '') + value.length + value; }
    function keyType(k) {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)) return 'random';
      if (k.length <= 77 && /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(k)) return 'email';
      if (/^\+55\d{10,11}$/.test(k)) return 'phone';
      if (/^\d{11}$/.test(k)) return 'cpf';
      if (/^\d{14}$/.test(k)) return 'cnpj';
      return null;
    }
    function payload(p) {
      p = p || {};
      var key = typeof p.key === 'string' ? p.key.replace(/^\s+|\s+$/g, '') : '';
      var kt = key ? keyType(key) : null;
      if (!kt) return fail('bad_key');
      var name = clean(ascii(clean(p.name, 200)), 25), city = clean(ascii(clean(p.city, 200)), 15);
      if (!name) return fail('bad_name');
      if (!city) return fail('bad_city');
      var amount = '';
      if (p.amountMinor != null && p.amountMinor !== 0) {
        if (!isInt(p.amountMinor) || p.amountMinor < 0 || p.amountMinor > 999999999999) return fail('bad_amount');
        var cents = p.amountMinor % 100;
        amount = Math.floor(p.amountMinor / 100) + '.' + (cents < 10 ? '0' : '') + cents;
      }
      var txid = p.txid == null || p.txid === '' ? '***' : p.txid;
      if (txid !== '***' && !/^[A-Za-z0-9]{1,25}$/.test(String(txid))) return fail('bad_txid');
      var text = p.text == null ? '' : clean(ascii(clean(p.text, 200)), 72), truncated = false;
      var room = 99 - 18 - 4 - key.length - 4; // tag 26 holds at most 99 characters: gui + key + text
      if (text.length > room) { text = room > 0 ? clean(text, room) : ''; truncated = true; }
      var mai = tlv('00', 'br.gov.bcb.pix') + tlv('01', key) + (text ? tlv('02', text) : '');
      var body = tlv('00', '01') + tlv('26', mai) + tlv('52', '0000') + tlv('53', '986') + (amount ? tlv('54', amount) : '') +
        tlv('58', 'BR') + tlv('59', name) + tlv('60', city) + tlv('62', tlv('05', String(txid))) + '6304';
      var r = { ok: true, payload: body + crc16(body), keyType: kt };
      if (truncated) r.textTruncated = true;
      return r;
    }
    return { crc16: crc16, payload: payload };
  })();

  var upi = {
    link: function (p) {
      p = p || {};
      var vpa = typeof p.vpa === 'string' ? p.vpa : '';
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}@[A-Za-z][A-Za-z0-9]{1,31}$/.test(vpa)) return fail('bad_vpa');
      var name = clean(p.name, 60);
      if (!name) return fail('bad_name');
      if (p.currency != null && p.currency !== 'INR') return fail('currency_not_supported');
      var am = '';
      if (p.amountMinor != null && p.amountMinor !== 0) {
        if (!isInt(p.amountMinor) || p.amountMinor < 0 || p.amountMinor > 999999999) return fail('bad_amount');
        var cents = p.amountMinor % 100;
        am = Math.floor(p.amountMinor / 100) + '.' + (cents < 10 ? '0' : '') + cents;
      }
      var note = p.note == null ? '' : clean(p.note, 200), truncated = false;
      if (note.length > 50) { note = clean(note, 50); truncated = true; }
      var url = 'upi://pay?pa=' + vpa + '&pn=' + enc(name) + (am ? '&am=' + am : '') + '&cu=INR' + (note ? '&tn=' + enc(note) : '');
      var r = { ok: true, url: url, vpa: vpa };
      if (truncated) r.noteTruncated = true;
      return r;
    }
  };

  var IBAN_LEN = { TR: 26, PK: 24, SA: 24, AE: 23, EG: 29, MA: 28, GB: 22, DE: 22, FR: 27, ES: 24, IT: 27, NL: 18, PT: 25, BR: 29 };
  var IBAN_COUNTRIES = { TR: 1, PK: 1, SA: 1, AE: 1, EG: 1, MA: 1 };
  function validateIban(v) {
    var s = String(v == null ? '' : v).replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
    if (has(IBAN_LEN, s.slice(0, 2)) && IBAN_LEN[s.slice(0, 2)] !== s.length) return false;
    var r = s.slice(4) + s.slice(0, 4), rem = 0;
    for (var i = 0; i < r.length; i++) {
      var c = r.charCodeAt(i), d = c >= 65 ? String(c - 55) : r.charAt(i);
      for (var j = 0; j < d.length; j++) rem = (rem * 10 + (d.charCodeAt(j) - 48)) % 97;
    }
    return rem === 1;
  }
  function validateClabe(v) {
    var s = String(v == null ? '' : v);
    if (!/^\d{18}$/.test(s)) return false;
    var w = [3, 7, 1], sum = 0;
    for (var i = 0; i < 17; i++) sum += (Number(s.charAt(i)) * w[i % 3]) % 10;
    return (10 - (sum % 10)) % 10 === Number(s.charAt(17));
  }
  var bank = {
    validateIban: validateIban,
    validateClabe: validateClabe,
    block: function (d, o) {
      d = d || {}; o = o || {};
      var lang = resolveLang(o.lang || defaultLang()), country = typeof d.country === 'string' ? d.country.toUpperCase() : '';
      var holder = clean(d.holder, 80);
      if (!holder) return fail('bad_holder');
      var acct = clean(d.account, 40), check = 'unchecked', label = 'accountNumber', copy = acct;
      if (!acct) return fail('bad_account');
      if (has(IBAN_COUNTRIES, country)) {
        if (!validateIban(acct) || acct.replace(/\s+/g, '').toUpperCase().slice(0, 2) !== country) return fail('bad_iban');
        check = 'iban'; label = 'iban'; copy = acct.replace(/\s+/g, '').toUpperCase();
      } else if (country === 'MX') {
        if (!validateClabe(acct.replace(/[\s-]/g, ''))) return fail('bad_clabe');
        check = 'clabe'; label = 'clabe'; copy = acct.replace(/[\s-]/g, '');
      } else if (country === 'NG') {
        if (!/^\d{10}$/.test(acct.replace(/[\s-]/g, ''))) return fail('bad_nuban');
        check = 'nuban'; copy = acct.replace(/[\s-]/g, '');
      } else if (country === 'ID') {
        if (!/^\d{5,20}$/.test(acct.replace(/[\s-]/g, ''))) return fail('bad_account');
        check = 'digits'; copy = acct.replace(/[\s-]/g, '');
      } else if (!/^[A-Za-z0-9 ./-]{3,40}$/.test(acct)) return fail('bad_account');
      var lines = [], push = function (key, value, cp) { lines.push({ label: t(lang, key), value: value, copy: cp == null ? value : cp }); };
      var bankName = d.bank ? clean(d.bank, 60) : '';
      if (bankName) push('bank', bankName);
      push('holder', holder);
      push(label, acct, copy);
      var ref = d.reference ? clean(d.reference, 25) : '';
      if (ref) push('reference', ref);
      if (d.amountMinor != null && d.amountMinor !== 0 && typeof d.currency === 'string') {
        var amount;
        try { amount = H.fmt.money(d.amountMinor, { currency: d.currency, locale: o.locale, lang: lang }); } catch (e) { return fail('bad_amount'); }
        push('amount', amount);
      }
      var text = lines.map(function (l) { return l.label + ': ' + l.value; }).join('\n');
      return { ok: true, lines: lines, text: text, check: check, note: check === 'unchecked' || check === 'digits' ? '' : t(lang, 'bankNote') };
    }
  };

  var image = {
    block: function (p) {
      p = p || {};
      var src = typeof p.src === 'string' ? p.src : '';
      var okFile = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,98}\.(?:png|jpe?g|webp|gif)$/i.test(src) && src.indexOf('..') < 0;
      var okData = src.length <= 200000 && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+\/=]{4,}$/.test(src);
      if (!okFile && !okData) return fail('bad_image');
      var html = '<figure class="pack-pay-image"><img src="' + esc(src) + '" alt="' + esc(clean(p.alt, 100)) + '" style="max-width:100%;height:auto">' +
        (p.amountText ? '<figcaption>' + esc(clean(p.amountText, 60)) + '</figcaption>' : '') + '</figure>';
      return { ok: true, html: html };
    }
  };

  var link = {
    check: function (url, hosts) {
      var list = Array.isArray(hosts) ? hosts : H.config.linkHosts();
      if (typeof url !== 'string' || !url || url.length > 2000) return fail('bad_url');
      var u;
      try { u = new URL(url); } catch (e) { return fail('bad_url'); }
      if (u.protocol !== 'https:' || u.username || u.password || u.port) return fail('bad_url');
      var host = u.hostname.toLowerCase();
      for (var i = 0; i < list.length; i++) {
        var e = typeof list[i] === 'string' ? list[i].toLowerCase() : '';
        if (!e) continue;
        if (e.indexOf('*.') === 0) { var suf = e.slice(1); if (host.length > suf.length && host.slice(-suf.length) === suf) return { ok: true, url: u.href, host: host }; }
        else if (host === e) return { ok: true, url: u.href, host: host };
      }
      return fail('host_not_allowed');
    },
    open: function (url, hosts) {
      var c = link.check(url, hosts);
      if (!c.ok) return c;
      if (!openUrl(c.url)) return fail('blocked', { url: c.url });
      return c;
    }
  };


  // hooks.js freezes window.hooks, so the extended copy replaces it
  W.hooks = Object.freeze(Object.assign({}, H, {
    pay: { pix: pix, upi: upi, bank: bank, image: image, link: link, disclaimer: function (lang) { return t(lang || defaultLang(), 'disclaimer'); } },
    qr: { available: false, svg: function () { return null; } }
  }));
})();
