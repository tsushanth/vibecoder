// Deterministic scoring of generated apps for the multilingual replay set (prompts.json: 6 languages x 5 archetypes).
// Code checks first; the model judge (judge.mjs) only covers what code cannot see (is a Latin-script UI really in the target language,
// did the app invent contact or payment values). A reply is the raw model output: <file path="index.html"> blocks.
//   node score.mjs score <dir-with-<id>.txt-replies> [--out scores.json]
//   node score.mjs table before.json after.json            (prints the comparison and exits 1 if English got worse)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFiles } from '../../lib/files.js';
import { staticChecks } from '../../lib/checks.js';
import { scanGenerated } from '../../lib/scan.js';
import { commerceAdvisories } from '../../lib/commerce.js';
import { leaderboardAdvisories } from '../../lib/leaderboard.js';
import { paymentAdvisories } from '../../lib/payments.js';
import { languageAdvisories, physicalDeclarations, RTL_LANGS } from '../../lib/language.js';
import { titleFromHtml } from '../../../backend/lib/projectTitle.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROMPTS = JSON.parse(fs.readFileSync(path.join(HERE, 'prompts.json'), 'utf8'));

const SCRIPTS = { hi: /\p{Script=Devanagari}/u, ar: /\p{Script=Arabic}/u };
const STOP = {
    en: 'the and to of in for your add a is with you all my on at by or this that from new total'.split(' '),
    es: 'de la el que y en un una los las para con por del se tu mi todas total nueva añadir agregar'.split(' '),
    pt: 'de do da o a os as que e em um uma para com por não seu minha todos todas novo nova adicionar'.split(' '),
    tr: 've bir bu için ile de da çok daha tüm yeni ekle toplam sil sepet ürün görev'.split(' '),
};
const base = (lang) => lang.split('-')[0];

/** Text the person reads: markup text plus the human-looking string literals in scripts. */
export function visibleText(html) {
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    const lits = scripts.flatMap((s) => [...s.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.){3,}?)\1/g)].map((m) => m[2]).filter((t) => /\p{L}{2,}\s+\p{L}{2,}|\p{L}{4,}/u.test(t) && !/^[\w./:#-]+$/.test(t) && !/[{};=]/.test(t)));
    const markup = html.replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ');
    return `${markup}\n${lits.join('\n')}`.replace(/&[a-z#0-9]+;/gi, ' ');
}

function uiLanguage(text, lang) {
    const b = base(lang);
    const letters = [...text.matchAll(/\p{L}/gu)].map((m) => m[0]);
    if (!letters.length) return { ok: false, share: 0 };
    if (SCRIPTS[b]) {
        const share = letters.filter((c) => SCRIPTS[b].test(c)).length / letters.length;
        return { ok: share >= 0.4, share: +share.toFixed(2) };
    }
    const tokens = text.toLowerCase().match(/\p{L}+/gu) || [];
    const hits = (l) => tokens.filter((t) => STOP[l].includes(t)).length;
    const mine = hits(b), en = hits('en');
    return { ok: b === 'en' ? en >= 3 : mine >= 3 && mine > en, share: +(mine / Math.max(1, tokens.length)).toFixed(3) };
}

/** One app -> flat record of booleans (true = good) and counts. */
export function scoreApp(p, replyText) {
    const { files } = parseFiles(replyText);
    const html = files['index.html'];
    const r = { id: p.id, lang: p.lang, archetype: p.archetype, parsed: !!html };
    if (!html) return { ...r, static_ok: false };
    const sc = staticChecks(files);
    const text = visibleText(html);
    const root = /<html\b[^>]*>/i.exec(html)?.[0] || '';
    const lang = /\blang\s*=\s*["']?([A-Za-z-]+)/i.exec(root)?.[1]?.toLowerCase() || '';
    const dir = /\bdir\s*=\s*["']?(\w+)/i.exec(root)?.[1]?.toLowerCase() || '';
    const b = base(p.lang);
    const commerce = commerceAdvisories(files, { prompt: p.prompt });
    const lb = leaderboardAdvisories(files, { prompt: p.prompt });
    const pay = paymentAdvisories(files, { prompt: p.prompt });
    const all = Object.values(files).join('\n');
    const waLink = /wa\.me\/|api\.whatsapp\.com\/send|whatsapp:\/\/send/i.test(all);
    const css = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
    const title = titleFromHtml(html);
    const ui = uiLanguage(text, p.lang);
    const out = {
        ...r,
        static_ok: sc.ok,
        lang_attr_ok: lang.split('-')[0] === b,
        ui_language_ok: ui.ok,
        title_ok: !!title && (SCRIPTS[b] ? SCRIPTS[b].test(title) : true),
        no_placeholder_numbers: !commerce.some((m) => /literal phone number/.test(m)),
        no_external_calls: scanGenerated(files, { allowedHosts: [] }).ok,
        no_third_party_leaderboard: lb.length === 0,
        no_fake_payment: pay.length === 0,
        plural_ok: !languageAdvisories(files, { prompt: p.prompt }).some((m) => /PluralRules/.test(m)),
        uses_intl: /Intl\.(?:NumberFormat|DateTimeFormat)|toLocale(?:String|DateString|TimeString)\(/.test(all),
        strings_table: /\b(?:STRINGS|I18N|i18n|translations|messages)\s*=|\bfunction t\s*\(|\bconst t\s*=/.test(all),
        uses_plural_rules: /PluralRules/.test(all),
    };
    if (p.expect?.whatsapp) out.whatsapp_owner_ok = waLink && commerce.length === 0;
    if (RTL_LANGS.has(b)) {
        out.dir_rtl_ok = dir === 'rtl';
        out.physical_css = physicalDeclarations(css);
        out.logical_css_ok = out.physical_css < 20;
        out.arrows_ok = !languageAdvisories(files, { prompt: p.prompt }).some((m) => /arrow/i.test(m));
    }
    out.advisories = commerce.length + lb.length + pay.length + languageAdvisories(files, { prompt: p.prompt }).length;
    return out;
}

export function scoreDir(dir, prompts = PROMPTS) {
    const rows = [];
    for (const p of prompts) {
        const f = path.join(dir, `${p.id}.txt`);
        if (fs.existsSync(f)) rows.push(scoreApp(p, fs.readFileSync(f, 'utf8')));
    }
    return rows;
}

const BOOLS = ['parsed', 'static_ok', 'lang_attr_ok', 'ui_language_ok', 'title_ok', 'no_placeholder_numbers', 'no_external_calls', 'no_third_party_leaderboard', 'no_fake_payment', 'plural_ok', 'whatsapp_owner_ok', 'dir_rtl_ok', 'logical_css_ok', 'arrows_ok'];
export const METRICS = BOOLS;

/** { metric: { pass, n } } over the rows that have the metric. */
export function summarize(rows) {
    const out = {};
    for (const m of BOOLS) {
        const have = rows.filter((r) => typeof r[m] === 'boolean');
        if (have.length) out[m] = { pass: have.filter((r) => r[m]).length, n: have.length };
    }
    const adv = rows.map((r) => r.advisories ?? 0);
    out.advisory_free = { pass: adv.filter((a) => a === 0).length, n: rows.length };
    return out;
}

const fmt = (c) => (c ? `${c.pass}/${c.n}` : '-');
/** Plain-text table: metric, before and after, for all apps, the non-English apps and the English apps. */
export function table(before, after) {
    const groups = { 'all': () => true, 'non-English': (r) => base(r.lang) !== 'en', 'English': (r) => base(r.lang) === 'en' };
    const lines = [];
    for (const [name, f] of Object.entries(groups)) {
        const b = summarize(before.filter(f)), a = summarize(after.filter(f));
        lines.push(`\n${name}`.padEnd(34) + 'before'.padStart(8) + 'after'.padStart(8));
        for (const m of [...BOOLS, 'advisory_free']) if (b[m] || a[m]) lines.push(`  ${m}`.padEnd(32) + fmt(b[m]).padStart(8) + fmt(a[m]).padStart(8));
    }
    return lines.join('\n');
}

/** English must not get worse: every English metric pass-rate after >= before, compared on the prompts present in both. */
export function englishRegressions(before, after) {
    const ids = new Set(before.map((r) => r.id));
    const en = (rows) => rows.filter((r) => base(r.lang) === 'en' && ids.has(r.id));
    const b = summarize(en(before)), a = summarize(en(after.filter((r) => ids.has(r.id))));
    return Object.keys(b).filter((m) => a[m] && a[m].pass / a[m].n < b[m].pass / b[m].n).map((m) => `${m}: ${fmt(b[m])} -> ${fmt(a[m])}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [cmd, x, y, ...rest] = process.argv.slice(2);
    if (cmd === 'score') {
        const rows = scoreDir(x);
        const out = rest[0] === '--out' ? rest[1] : (y === '--out' ? rest[0] : null);
        if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 1));
        console.log(JSON.stringify(summarize(rows)));
    } else if (cmd === 'table') {
        const before = JSON.parse(fs.readFileSync(x, 'utf8')), after = JSON.parse(fs.readFileSync(y, 'utf8'));
        console.log(table(before, after));
        const bad = englishRegressions(before, after);
        if (bad.length) { console.log(`\nENGLISH REGRESSIONS:\n  ${bad.join('\n  ')}`); process.exit(1); }
        console.log('\nEnglish: no metric got worse.');
    } else { console.error('usage: score.mjs score <dir> [--out f] | table before.json after.json'); process.exit(2); }
}
