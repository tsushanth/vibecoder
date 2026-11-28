// Language, direction and formatting checks for generated pages (item: RTL, plurals). Advisories only.
export const RTL_LANGS = new Set(['ar', 'fa', 'he', 'ur', 'ps', 'yi', 'ckb', 'dv', 'sd', 'ug']);
// languages without singular/plural word forms: "N word" needs no plural table
const NO_PLURAL = new Set(['id', 'ms', 'vi', 'zh', 'ja', 'ko', 'th', 'tl']);
const SCRIPT = [
    ['rtl', /[\p{Script=Arabic}\p{Script=Hebrew}]/u],
    ['non-latin', /[\p{Script=Devanagari}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Greek}]/u],
];
const TEXT_FILE = /\.(html?|css|js|mjs)$/i;
const MIRROR = /scaleX\(\s*-1|rotate\(\s*180deg|\[dir=["']?rtl|:dir\(\s*rtl|dir\s*={2,3}\s*['"]rtl|isRtl|rtlArrow/i;

const rootTag = (html) => /<html\b[^>]*>/i.exec(html)?.[0] || '';
const attr = (tag, name) => new RegExp(String.raw`\b${name}\s*=\s*["']?([A-Za-z-]+)`, 'i').exec(tag)?.[1]?.toLowerCase() || '';

/** Count of physical left/right declarations that are not inside a rule that is already scoped to RTL. */
export function physicalDeclarations(css) {
    let n = 0;
    for (const m of String(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (/\[dir|:dir\(|\.rtl\b|\brtl\b/i.test(m[1])) continue;
        for (const d of m[2].split(';')) {
            const dec = d.trim().toLowerCase();
            if (/^(?:margin|padding)-(?:left|right)\s*:/.test(dec)
                || /^text-align\s*:\s*(?:left|right)\b/.test(dec)
                || /^float\s*:\s*(?:left|right)\b/.test(dec)
                || /^clear\s*:\s*(?:left|right)\b/.test(dec)
                || /^(?:left|right)\s*:/.test(dec)
                || /^border-(?:left|right)(?:-[a-z]+)?\s*:/.test(dec)
                || /^border-(?:top|bottom)-(?:left|right)-radius\s*:/.test(dec)) n += 1;
        }
    }
    return n;
}

const cssOf = (files) => Object.entries(files).filter(([p]) => TEXT_FILE.test(p)).map(([p, c]) => (/\.css$/i.test(p) ? c : [...String(c).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n'))).join('\n');

export function languageAdvisories(files, { prompt = '' } = {}) {
    const html = files['index.html'];
    if (typeof html !== 'string') return [];
    const out = [];
    const tag = rootTag(html);
    const lang = attr(tag, 'lang');
    const base = lang.split('-')[0];
    const dir = attr(tag, 'dir') || attr(/<body\b[^>]*>/i.exec(html)?.[0] || '', 'dir');
    const p = String(prompt);
    const script = SCRIPT.find(([, re]) => re.test(p))?.[0];
    const rtl = RTL_LANGS.has(base) || script === 'rtl';

    if (!lang) out.push('The <html> tag has no lang attribute. Set lang to the language of the app (for example lang="es", "pt-BR", "ar").');
    else if (script && base === 'en') out.push(`The request is not in English but <html lang="en">. Set lang to the language the app is written in.`);
    if (rtl && dir !== 'rtl') out.push('The app is for a right-to-left language but <html> has no dir="rtl". Set dir="rtl" (derive it from lang in one place).');
    if (rtl) {
        const n = physicalDeclarations(cssOf(files));
        if (n >= 20) out.push(`The CSS has ${n} hard-coded left/right rules, which break in a right-to-left layout. Use logical properties (margin-inline-start/end, padding-inline-start/end, inset-inline-start/end, border-inline-start/end, text-align: start/end, float: inline-start/end) instead.`);
        const all = Object.entries(files).filter(([f]) => TEXT_FILE.test(f)).map(([, c]) => c).join('\n');
        if (/[←→]/.test(html) && !MIRROR.test(all)) out.push('Directional arrows (← →) are not mirrored for right-to-left. Show "previous" on the start side and "next" on the end side, for example with [dir=rtl] .arrow { transform: scaleX(-1) } or by choosing the glyph from dir.');
    }
    if (lang && base !== 'en' && !NO_PLURAL.has(base)) {
        const all = Object.entries(files).filter(([f]) => TEXT_FILE.test(f)).map(([, c]) => c).join('\n');
        const countLabel = /\$\{\s*[\w.$[\]()]*(?:count|total|done|completed|remaining|pending|length|num|items|tasks|left)[\w.$[\]()]*\s*\}\s+\p{L}{3,}/iu;
        if (countLabel.test(all) && !/PluralRules|plural/i.test(all)) out.push('Count labels such as "${n} <word>" have one fixed form, which is wrong for 1 (and for 2, 5... in some languages). Use Intl.PluralRules(lang).select(n) with a table of forms per noun.');
    }
    return out;
}
