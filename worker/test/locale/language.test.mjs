import test from 'node:test';
import assert from 'node:assert/strict';
import { languageAdvisories, physicalDeclarations, RTL_LANGS } from '../../lib/language.js';
import { SECTIONS } from '../../lib/localeRules.js';

const page = ({ lang = 'ar', dir = 'rtl', css = '', body = '', script = '' } = {}) =>
    `<!doctype html><html${lang ? ` lang="${lang}"` : ''}${dir ? ` dir="${dir}"` : ''}><head><meta name="viewport" content="width=device-width"><title>t</title><style>${css}</style></head><body>${body}<script>${script}</script></body></html>`;
const physical = (n) => Array.from({ length: n }, (_, i) => `.c${i}{margin-left:8px}`).join('\n');

test('physical left/right declarations are counted, logical ones and [dir=rtl] overrides are not', () => {
    assert.equal(physicalDeclarations('.a{margin-left:1px;text-align:right;float:left}.b{padding-right:2px}'), 4);
    assert.equal(physicalDeclarations('.a{margin-inline-start:1px;text-align:start;inset-inline-end:0}'), 0);
    assert.equal(physicalDeclarations('[dir="rtl"] .a{margin-left:1px;margin-right:0}html[dir=rtl] .b{text-align:right}'), 0);
    assert.equal(physicalDeclarations('.a{position:absolute;left:0;right:10px;border-left:1px solid red;border-top-left-radius:4px}'), 4);
    assert.equal(physicalDeclarations('@media (max-width:600px){.a{margin-right:3px}}'), 1);
});

test('RTL output with 20 or more physical rules is flagged; 19 is not', () => {
    assert.match(languageAdvisories({ 'index.html': page({ css: physical(20) }) }, { prompt: '' }).join(' '), /logical/i);
    assert.deepEqual(languageAdvisories({ 'index.html': page({ css: physical(19) }) }, { prompt: '' }).filter((m) => /logical/i.test(m)), []);
});

test('LTR output is never flagged for physical rules', () => {
    assert.deepEqual(languageAdvisories({ 'index.html': page({ lang: 'es', dir: 'ltr', css: physical(60) }) }, { prompt: 'app' }).filter((m) => /logical/i.test(m)), []);
});

test('Arabic-script request without lang/dir rtl is flagged', () => {
    const out = languageAdvisories({ 'index.html': page({ lang: 'en', dir: '' }) }, { prompt: 'اصنع تطبيق اختبارات لمراجعة امتحان الرياضيات' });
    assert.match(out.join(' '), /dir="rtl"/);
    const ok = languageAdvisories({ 'index.html': page({ lang: 'ar', dir: 'rtl' }) }, { prompt: 'اصنع تطبيق اختبارات' });
    assert.deepEqual(ok, []);
});

test('a missing lang attribute is flagged for non-English requests', () => {
    assert.match(languageAdvisories({ 'index.html': page({ lang: '', dir: '' }) }, { prompt: 'Crea una app de tareas' }).join(' '), /lang/);
});

test('rtl languages are the expected ones', () => {
    for (const l of ['ar', 'fa', 'he', 'ur']) assert.ok(RTL_LANGS.has(l), l);
    assert.ok(!RTL_LANGS.has('hi'));
});

test('arrows in an RTL app that are not mirrored are flagged; mirrored ones pass', () => {
    const bad = page({ body: '<button>← السؤال السابق</button><button>السؤال التالي →</button>' });
    assert.match(languageAdvisories({ 'index.html': bad }, {}).join(' '), /arrow/i);
    const good = page({ body: '<button>← السؤال السابق</button>', css: '[dir=rtl] .arrow{transform:scaleX(-1)}' });
    assert.deepEqual(languageAdvisories({ 'index.html': good }, {}).filter((m) => /arrow/i.test(m)), []);
});

test('count labels written as "${n} word" without Intl.PluralRules are flagged for non-English apps', () => {
    const bad = page({ lang: 'es', dir: 'ltr', script: 'el.textContent = `${total} tareas totales • ${done} completadas`;' });
    assert.match(languageAdvisories({ 'index.html': bad }, { prompt: 'app de tareas' }).join(' '), /PluralRules/);
    const good = page({ lang: 'es', dir: 'ltr', script: 'const pr = new Intl.PluralRules("es"); el.textContent = `${total} ${pr.select(total) === "one" ? "tarea" : "tareas"}`;' });
    assert.deepEqual(languageAdvisories({ 'index.html': good }, { prompt: 'app de tareas' }).filter((m) => /PluralRules/.test(m)), []);
});

test('English apps are not asked for plural tables (the baseline must not get more expensive)', () => {
    const en = page({ lang: 'en', dir: 'ltr', script: 'el.textContent = `${total} tasks`;' });
    assert.deepEqual(languageAdvisories({ 'index.html': en }, { prompt: 'a to-do app' }), []);
});

test('the rules block names the things the checks look for', () => {
    const t = SECTIONS.language;
    for (const w of ['lang', 'dir="rtl"', 'margin-inline-start', 'text-align: start', 'Intl.PluralRules', 'Intl.NumberFormat', 'Intl.DateTimeFormat', 'mirror', 'STRINGS']) assert.ok(t.includes(w), w);
});
