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
