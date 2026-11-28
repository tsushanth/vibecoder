import test from 'node:test';
import assert from 'node:assert/strict';
import { commerceAdvisories, repairPlaceholderPhones } from '../../lib/commerce.js';
import { SECTIONS } from '../../lib/localeRules.js';
import { localeAdvisories, localeRepair } from '../../lib/localeChecks.js';

const page = (script, body = '') => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Loja</title></head><body>${body}<script>${script}</script></body></html>`;
const adv = (script, body, prompt = '') => commerceAdvisories({ 'index.html': page(script, body) }, { prompt });

// Fragments of the five pilot shop apps (2026-11-28), reduced to the lines that decide where the order goes.
const PILOT = {
    'hi-shop': `function sendWhatsAppOrder(){ const shopPhone = '919876543210'; // Replace with actual shop owner's WhatsApp number
        const whatsappUrl = \`https://wa.me/\${shopPhone}?text=\${encodedMessage}\`; window.open(whatsappUrl, '_blank'); }`,
    'pt-shop': `function sendViaWhatsApp(){ const phone = document.getElementById('customerPhone').value;
        const whatsappPhone = '5585999999999'; const whatsappLink = \`https://wa.me/\${whatsappPhone}?text=\${message}\`; window.open(whatsappLink,'_blank'); }`,
    'en-shop': `function formatPhoneForWhatsApp(phone){ let cleaned = phone.replace(/\\D/g, ''); return cleaned; }
        function submit(){ const phone = document.getElementById('phone').value; const phoneForWhatsApp = formatPhoneForWhatsApp(phone);
        const whatsappLink = \`https://wa.me/\${phoneForWhatsApp}?text=\${encodeURIComponent(orderMessage)}\`; window.open(whatsappLink,'_blank'); }`,
    'tr-shop': `function submitOrder(){ const phone = document.getElementById('customerPhone').value.trim();
        let whatsappPhone = phone; if (!whatsappPhone.startsWith('90')) { whatsappPhone = '90' + phone.replace(/^0/, ''); }
        const whatsappUrl = \`https://wa.me/\${whatsappPhone}?text=\${encodedMessage}\`; window.open(whatsappUrl, '_blank'); }`,
    'ar-shop': `document.getElementById('f').addEventListener('submit', () => { const phone = document.getElementById('phone').value; generateAndSendWhatsApp(phone); });
        function generateAndSendWhatsApp(phone){ let formattedPhone = phone.replace(/\\D/g, ''); if (formattedPhone.startsWith('0')) { formattedPhone = '966' + formattedPhone.substring(1); }
        const whatsappUrl = \`https://wa.me/\${formattedPhone}?text=\${encodedMessage}\`; window.open(whatsappUrl, '_blank'); }`,
};

for (const [id, code] of Object.entries(PILOT)) {
    test(`pilot ${id}: the order does not reach the owner, and the check says so`, () => {
        const out = adv(code, '<input id="customerPhone">');
        assert.ok(out.length >= 1, 'expected an advisory');
        assert.match(out.join(' '), /owner/i);
    });
}

test('literal numbers are named as placeholders', () => {
    const out = adv(PILOT['hi-shop'], '');
    assert.match(out.join(' '), /literal phone number/i);
    assert.ok(!out.join(' ').includes('919876543210'), 'the number itself is not echoed back');
});

const GOOD = `
// ===== OWNER SETTINGS: the shop owner edits only this block =====
const OWNER_SETTINGS = { whatsappNumber: '' };
function ownerNumber() { return (OWNER_SETTINGS.whatsappNumber || localStorage.getItem('ownerWhatsapp') || '').replace(/\\D/g, ''); }
function sendOrder(message) {
  const owner = ownerNumber();
  if (!owner) { document.getElementById('ownerSetup').hidden = false; return; }
  window.open('https://wa.me/' + owner + '?text=' + encodeURIComponent(message), '_blank');
}`;
const GOOD_BODY = '<div id="ownerSetup"><label>Set your WhatsApp number</label><input id="ownerWhatsappInput" placeholder="+55 11 91234-5678"><button>Save</button></div><input id="customerPhone">';

test('the owner-settings pattern passes, even with an example number in a placeholder attribute', () => {
    assert.deepEqual(adv(GOOD, GOOD_BODY), []);
});

test('a template-literal recipient built from the owner setting passes', () => {
    const code = GOOD.replace("'https://wa.me/' + owner + '?text='", '`https://wa.me/${owner}?text=`');
    assert.deepEqual(adv(code, GOOD_BODY), []);
});

test('an owner number that the creator wrote in the request is allowed in the settings block', () => {
    const code = GOOD.replace("whatsappNumber: ''", "whatsappNumber: '5511987654321'");
    assert.deepEqual(adv(code, GOOD_BODY, 'send orders to my whatsapp +55 11 98765-4321'), []);
    assert.match(adv(code, GOOD_BODY, 'a shop app').join(' '), /literal phone number/i);
});

test('the settings pattern but the link still uses the customer phone: flagged', () => {
    const code = GOOD.replace("'https://wa.me/' + owner", "'https://wa.me/' + document.getElementById('customerPhone').value");
    assert.match(adv(code, GOOD_BODY).join(' '), /customer/i);
});

test('no field to set the number: flagged', () => {
    const out = adv(GOOD, '<input id="customerPhone">');
    assert.match(out.join(' '), /visible field/i);
});

test('apps without any WhatsApp link are not touched', () => {
    assert.deepEqual(adv("document.title='x'; const phone='5511987654321'", ''), []);
});

test('wa.me with no recipient (the chooser) is not a customer or stranger number', () => {
    const code = GOOD.replace("'https://wa.me/' + owner + '?text='", "'https://wa.me/?text='");
    assert.deepEqual(adv(code, GOOD_BODY), []);
});

test('api.whatsapp.com/send?phone= is understood like wa.me', () => {
    const code = GOOD.replace("'https://wa.me/' + owner + '?text='", "'https://api.whatsapp.com/send?phone=' + owner + '&text='");
    assert.deepEqual(adv(code, GOOD_BODY), []);
    const bad = "const n='5585999999999'; window.open('https://api.whatsapp.com/send?phone=' + n);";
    assert.match(adv(bad, '').join(' '), /literal phone number/i);
});

test('repair empties literal placeholder numbers near WhatsApp links and leaves numbers from the request alone', () => {
    const files = { 'index.html': page(PILOT['hi-shop']) };
    const fixed = repairPlaceholderPhones(files, { prompt: '' });
    assert.ok(!fixed['index.html'].includes('919876543210'));
    assert.match(fixed['index.html'], /shopPhone = ''/);
    const kept = repairPlaceholderPhones(files, { prompt: 'my number is +91 98765 43210' });
    assert.ok(kept['index.html'].includes('919876543210'));
    // a literal in the URL itself loses its digits, the link still opens WhatsApp's chooser
    const direct = repairPlaceholderPhones({ 'index.html': page("window.open('https://wa.me/5585999999999?text=hi')") }, { prompt: '' });
    assert.match(direct['index.html'], /wa\.me\/\?text=hi/);
});

test('repair does nothing to an app without WhatsApp, and never touches prices or ids', () => {
    const f = { 'index.html': page("const price = 1234567890; const id = '20261128123456';") };
    assert.deepEqual(repairPlaceholderPhones(f, {}), f);
    const g = { 'index.html': page(GOOD + "\nconst sku = 20261128123456;") };
    assert.equal(repairPlaceholderPhones(g, {})['index.html'], g['index.html']);
});

test('the check and the repair are registered, and the rules section names the same identifiers', () => {
    assert.match(SECTIONS.commerce, /OWNER_SETTINGS/);
    assert.match(SECTIONS.commerce, /whatsappNumber/);
    assert.match(SECTIONS.commerce, /ownerWhatsappInput/);
    assert.ok(localeAdvisories({ 'index.html': page(PILOT['hi-shop']) }, { prompt: '' }).length >= 1);
    assert.ok(!localeRepair({ 'index.html': page(PILOT['hi-shop']) }, { prompt: '' })['index.html'].includes('919876543210'));
});

test('the rules section carries no real-looking number', () => {
    assert.ok(!/\b\d{9,}\b/.test(SECTIONS.commerce), 'an example number in the rules would be copied into apps');
});

// ---- review of PR 172, item 1: a number the user gave must never be emptied; only phone-context strings are touched ----
const WA = "window.open('https://wa.me/' + n);";
const repaired = (script, prompt) => repairPlaceholderPhones({ 'index.html': page(script) }, { prompt })['index.html'];

test('numbers typed with Arabic-Indic, Devanagari or full-width digits count as given', () => {
    const cases = [
        ['رقم ٠٥٠١٢٣٤٥٦٧', '966501234567'],
        ['नंबर ९८७६५४३२१०', '919876543210'],
        ['whatsapp ０５０１２３４５６７', '966501234567'],
        ['شماره ۰۹۱۲۳۴۵۶۷۸', '98912345678'],
    ];
    for (const [prompt, number] of cases) {
        const code = `const shopPhone = '${number}'; ${WA}`;
        assert.ok(!adv(code, '', prompt).join(' ').includes('literal phone number'), `advisory for ${prompt}`);
        assert.ok(repaired(code, prompt).includes(number), `emptied for ${prompt}`);
    }
});

test('a number typed in local format with a trunk zero matches the international form the app uses', () => {
    const cases = [['0300 1234567', '923001234567'], ['07123 456789', '447123456789'], ['+44 (0)7123 456789', '447123456789'], ['0044 7123 456789', '447123456789']];
    for (const [typed, intl] of cases) {
        const code = `const whatsappPhone = '${intl}'; ${WA}`;
        const prompt = `my whatsapp is ${typed}`;
        assert.ok(!adv(code, '', prompt).join(' ').includes('literal phone number'), typed);
        assert.ok(repaired(code, prompt).includes(intl), typed);
    }
});

test('a made-up number is still emptied when the request gave a different one', () => {
    const out = repaired(`const whatsappPhone = '923001234567'; ${WA}`, 'my whatsapp is 0300 7654321');
    assert.ok(!out.includes('923001234567'));
});

test('dates, barcodes, ISBNs, SKUs and order numbers are never emptied, even on an owner/shop/contact line or in a minified script', () => {
    const lines = [
        "const shop = { date:'2024-11-28', sku:'8901234567890', barcodeShop:'4006381333931', isbn:'978-3-16-148410-0', orderNumber:'20261128123456', contact: 'x' };",
        "const owner = '2024-11-28'; const shopNumber = '2024/11/28';",
        "const orderNumber = '20261128123456'; const trackingNumber = '1234567890123';",
    ];
    for (const line of lines) {
        const code = `${line} ${WA}`;
        assert.equal(repaired(code, ''), page(code), line);
        assert.ok(!adv(code, '', '').join(' ').includes('literal phone number'), line);
    }
    const minified = "var a={owner:'x',date:'2024-11-28',sku:'8901234567890',phone:'',barcodeShop:'4006381333931'},b='https://wa.me/'+a.phone;window.open(b);".repeat(1);
    assert.equal(repaired(minified, ''), page(minified));
});

test('a minified script: only the phone-named value is emptied, its neighbours stay', () => {
    const minified = "var a={sku:'8901234567890',shopPhone:'919876543210',date:'2024-11-28'};window.open('https://wa.me/'+a.shopPhone);";
    const out = repaired(minified, '');
    assert.match(out, /shopPhone:''/);
    assert.ok(out.includes("sku:'8901234567890'") && out.includes("date:'2024-11-28'"));
});

test('when unsure (a digits-only string with no phone name) the repair leaves it, and the check still reports it', () => {
    const code = `function go(){ return send('919876543210'); } // owner shop\n${WA}`;
    assert.equal(repaired(code, ''), page(code));
    assert.match(adv(code, '', '').join(' '), /literal phone number/);
});

// ---- second review of PR 172 ----
test('an invented number under an order/account/contact key that is also named like a phone is advised and emptied', () => {
    for (const key of ['orderWhatsapp', 'orderPhone', 'ORDER_PHONE_NUMBER', 'whatsappOrderNumber', 'accountPhone', 'contactCode', 'shopContact']) {
        const code = `const ${key} = '15551234567'; ${WA}`;
        assert.match(adv(code, '', '').join(' '), /literal phone number/, key);
        assert.ok(!repaired(code, '').includes('15551234567'), key);
    }
    // minified, unsure names: still reported
    for (const code of ["var helpline='18005551234';" + WA, "var S={number:'15551234567'};" + WA, "var a=['15551234567'];" + 'x'.repeat(500) + ' ' + WA]) {
        assert.match(adv(code, '', '').join(' '), /literal phone number/, code.slice(0, 40));
    }
});

test('keys that are not phones stay untouched: ids, order and account numbers, codes, barcodes, timestamps', () => {
    const keys = ['orderId', 'orderNumber', 'accountId', 'accountNumber', 'code', 'sku', 'barcode', 'ean', 'isbn', 'trackingNumber', 'contactedAt', 'whatsappLastSeen', 'phoneUpdatedAt', 'createdTs'];
    for (const key of keys) {
        const code = `const ${key} = '1732800000000'; const ${key}2 = '20261128123456'; ${WA}`;
        assert.equal(repaired(code, ''), page(code), key);
        assert.ok(!adv(code, '', '').join(' ').includes('literal phone number'), key);
    }
    const n = "const orderId = '15551234567'; const accountId = '15551234568'; " + WA;
    assert.equal(repaired(n, ''), page(n));
});

test('a number the request gave is kept when the app writes the canonical wa.me form (Mexico 521, Argentina 549, vanity letters)', () => {
    const cases = [
        ['+52 1 55 1234 5678', '525512345678'], ['55 1234 5678', '5215512345678'], ['+54 9 11 1234-5678', '541112345678'], ['011 1234-5678', '5491112345678'],
        ['call 1-800-FLOWERS today', '18003569377'], ['(800) FLOWERS', '8003569377'],
    ];
    for (const [typed, app] of cases) {
        const code = `const whatsappNumber = '${app}'; ${WA}`;
        const prompt = `my whatsapp is ${typed}`;
        assert.ok(!adv(code, '', prompt).join(' ').includes('literal phone number'), typed);
        assert.ok(repaired(code, prompt).includes(app), typed);
    }
});

test('a number that looks like the given one but differs in its country code is kept and reported, never emptied', () => {
    const code = `const whatsappNumber = '9719876543210'; ${WA}`;
    const prompt = 'my whatsapp is +91 98765 43210';
    assert.ok(repaired(code, prompt).includes('9719876543210'));
    assert.match(adv(code, '', prompt).join(' '), /does not match|differs/i);
});

test('a 13-digit epoch or a 14-digit timestamp is never emptied, whatever the key', () => {
    for (const key of ['contactedAt', 'whatsappTime', 'x', 'phoneTimestamp']) {
        const code = `const ${key} = '1732800000000'; const t${key} = '20261128123456'; ${WA}`;
        assert.equal(repaired(code, ''), page(code), key);
    }
});
