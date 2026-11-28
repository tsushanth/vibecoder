import test from 'node:test';
import assert from 'node:assert/strict';
import { PROMPTS, scoreApp, summarize, table, englishRegressions, visibleText } from '../../eval/multilingual/score.mjs';
import { parseJudge, judgePrompt } from '../../eval/multilingual/judge.mjs';

test('the replay set is 6 languages x 5 archetypes, unique ids, 13 of them the pilot prompts', () => {
    assert.equal(PROMPTS.length, 30);
    assert.equal(new Set(PROMPTS.map((p) => p.id)).size, 30);
    assert.deepEqual([...new Set(PROMPTS.map((p) => p.lang))].sort(), ['ar', 'en', 'es', 'hi', 'pt-BR', 'tr']);
    assert.deepEqual([...new Set(PROMPTS.map((p) => p.archetype))].sort(), ['quiz', 'school', 'shop', 'todo', 'tracker']);
    for (const l of ['ar', 'en', 'es', 'hi', 'pt-BR', 'tr']) for (const a of ['quiz', 'school', 'shop', 'todo', 'tracker']) assert.equal(PROMPTS.filter((p) => p.lang === l && p.archetype === a).length, 1, `${l} ${a}`);
    assert.equal(PROMPTS.filter((p) => p.source === 'pilot').length, 13);
    assert.ok(PROMPTS.filter((p) => p.archetype === 'shop').every((p) => /whatsapp|واتساب|वॉट्सऐप|व्हाट्सऐप/i.test(p.prompt) && p.expect.whatsapp));
});

const reply = (html) => `Sure.\n<file path="index.html">\n${html}\n</file>`;
const page = ({ lang = 'es', dir = '', title = 'Tienda de ropa', css = '', body = '', script = '' } = {}) =>
    `<!doctype html><html lang="${lang}"${dir ? ` dir="${dir}"` : ''}><head><meta name="viewport" content="width=device-width"><title>${title}</title><style>${css}</style></head><body>${body}<script>${script}</script></body></html>`;
const SHOP = PROMPTS.find((p) => p.id === 'es-shop');

test('a clean Spanish shop with owner settings scores true on everything', () => {
    const script = `const OWNER_SETTINGS = { whatsappNumber: '' };
function send(m){ const owner=(OWNER_SETTINGS.whatsappNumber||localStorage.getItem('ownerWhatsapp')||'').replace(/\\D/g,''); if(!owner){ return; } window.open('https://wa.me/'+owner+'?text='+encodeURIComponent(m)); }`;
    const body = '<h1>Nuestra tienda de ropa para toda la familia</h1><p>Agrega tus productos al carrito y envía el pedido con un toque</p><input id="ownerWhatsappInput"><label>Configura tu número de WhatsApp para recibir los pedidos</label>';
    const r = scoreApp(SHOP, reply(page({ body, script })));
    for (const k of ['static_ok', 'lang_attr_ok', 'ui_language_ok', 'title_ok', 'no_placeholder_numbers', 'no_external_calls', 'no_third_party_leaderboard', 'no_fake_payment', 'plural_ok', 'whatsapp_owner_ok']) assert.equal(r[k], true, k);
    assert.equal(r.advisories, 0);
});

test('the pilot hi-shop failure is scored as failures', () => {
    const hi = PROMPTS.find((p) => p.id === 'hi-shop');
    const script = "const shopPhone = '919876543210'; window.open(`https://wa.me/${shopPhone}?text=x`);";
    const r = scoreApp(hi, reply(page({ lang: 'hi', title: 'कपड़ों की दुकान', body: '<h1>मेरी कपड़ों की दुकान में आपका स्वागत है</h1>', script })));
    assert.equal(r.no_placeholder_numbers, false);
    assert.equal(r.whatsapp_owner_ok, false);
    assert.equal(r.ui_language_ok, true);
    assert.equal(r.title_ok, true);
});

test('English UI in a Spanish app, a missing lang, and a Latin title in a Hindi app are caught', () => {
    const r = scoreApp(SHOP, reply(page({ lang: 'en', body: '<h1>Welcome to the shop</h1><p>Add all your items to the cart and send the order to the owner</p>' })));
    assert.equal(r.ui_language_ok, false);
    assert.equal(r.lang_attr_ok, false);
    const hi = PROMPTS.find((p) => p.id === 'hi-quiz');
    assert.equal(scoreApp(hi, reply(page({ lang: 'hi', title: 'Science Quiz', body: '<h1>विज्ञान क्विज़ में आपका स्वागत है</h1>' }))).title_ok, false);
});

test('an Arabic app gets the RTL metrics; English and Spanish apps do not', () => {
    const ar = PROMPTS.find((p) => p.id === 'ar-quiz');
    const css = Array.from({ length: 22 }, (_, i) => `.c${i}{margin-left:4px}`).join('');
    const r = scoreApp(ar, reply(page({ lang: 'ar', dir: 'rtl', title: 'اختبار الرياضيات', css, body: '<h1>اختبار الرياضيات للصف الثالث الثانوي</h1>' })));
    assert.equal(r.dir_rtl_ok, true);
    assert.equal(r.logical_css_ok, false);
    assert.equal(r.physical_css, 22);
    assert.equal('dir_rtl_ok' in scoreApp(SHOP, reply(page())), false);
});

test('a reply with no index.html is a parse failure, not a crash', () => {
    const r = scoreApp(SHOP, 'I cannot do that.');
    assert.equal(r.parsed, false);
    assert.equal(r.static_ok, false);
    assert.equal(summarize([r, scoreApp(SHOP, reply(page()))]).parsed.pass, 1);
});

test('summary and table count pass/total and the English guard compares like with like', () => {
    const mk = (id, lang, ok) => ({ id, lang, archetype: 'todo', static_ok: ok, title_ok: true, advisories: ok ? 0 : 2 });
    const before = [mk('en-a', 'en', true), mk('es-a', 'es', false)];
    const worse = [mk('en-a', 'en', false), mk('es-a', 'es', true)];
    assert.deepEqual(summarize(before).static_ok, { pass: 1, n: 2 });
    assert.match(table(before, worse), /static_ok\s+1\/2\s+1\/2/);
    assert.deepEqual(englishRegressions(before, worse).map((s) => s.split(':')[0]), ['static_ok', 'advisory_free']);
    assert.deepEqual(englishRegressions(before, before), []);
    // an English prompt present only in "after" cannot count as a regression
    assert.deepEqual(englishRegressions(before, [...before, mk('en-b', 'en', false)]), []);
});

test('visibleText keeps markup text and human-looking script strings, drops code', () => {
    const t = visibleText('<style>.a{color:red}</style><h1>Hola mundo</h1><script>const x = {a:1}; el.textContent = "Agregar tarea nueva"; fetch("/api/x")</script>');
    assert.match(t, /Hola mundo/);
    assert.match(t, /Agregar tarea nueva/);
    assert.doesNotMatch(t, /color:red|fetch/);
});

test('judge: the prompt is one batch, the parser tolerates fences and missing fields', () => {
    const p = judgePrompt([{ key: 'after/es-shop' }, { key: 'before/es-shop' }]);
    assert.match(p, /JSON array/);
    assert.deepEqual(parseJudge('```json\n[{"key":"a/b","language":"yes","invented":["+55 1"]},{"key":"a/c","language":"mixed"}]\n```'), { 'a/b': { language: 'yes', invented: ['+55 1'] }, 'a/c': { language: 'mixed', invented: [] } });
    assert.throws(() => parseJudge('no json'));
});
