// The title a project gets from the prompt it was built from. It appears in My Apps, on Explore and as the name of an exported APK.
// English prompts keep exactly the rule they always had. Other languages are cased with the language's rules (Turkish dotted/dotless i),
// cut at the first clause and by grapheme at a word boundary, and scripts without spaces (Thai, Chinese, Japanese) are split with
// Intl.Segmenter. A new app that names itself replaces this title (brandFromHtml below).

import { cutText } from './cutText.js';
import { readRootFile } from './bundleZip.js';

// Words that cannot end a title: the cut often lands on one ("I need to link a site" -> "I Need To Link A").
const DANGLING = new Set([
    // en
    'a', 'an', 'the', 'in', 'to', 'of', 'for', 'with', 'and', 'or', 'on', 'at', 'by', 'as', 'my', 'your', 'is', 'are', 'that', 'which', 'where',
    // es, pt, fr
    'de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'para', 'con', 'y', 'en', 'que', 'mi', 'mis', 'o', 'os', 'as', 'um', 'uma', 'da', 'do', 'das', 'dos', 'com', 'e', 'em', 'meu', 'minha', 'le', 'une', 'des', 'du', 'pour', 'avec', 'et', 'mon', 'ma', 'mes', 'dans', "l'", "d'",
    // tr, id
    'bir', 'için', 'ile', 've', 'bu', 'şu', 'untuk', 'dengan', 'yang', 'dan', 'di', 'ke', 'ini', 'itu', 'saya',
    // hi
    'के', 'की', 'का', 'एक', 'और', 'में', 'लिए', 'से', 'पर',
]);
const MAX_TITLE = 50;
const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const CLAUSE_END = /[，。！？；：、؟،؛]|[.!?;:](?=\s|$)|\n/u;
const BAD_CHARS = /[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩‎‏؜﻿]/g; // control, bidi override/isolate marks, BOM (ZWNJ and ZWJ are kept: Persian needs them)

const seg = (granularity, locale) => (typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(locale, { granularity }) : null);

/** Grapheme clusters (what a person sees as one character). */
export function graphemes(str, locale) {
    const s = String(str ?? '');
    const g = seg('grapheme', locale);
    return g ? [...g.segment(s)].map((x) => x.segment) : Array.from(s);
}

/** A locale for casing: Turkish and Azeri dotted/dotless i are chosen from the letters in the text itself. */
export function caseLocale(text) {
    return /[ğĞşŞıİ]/.test(text) ? 'tr' : undefined;
}

/** At most `max` graphemes, cut at the last word boundary that fits (never inside a word that fits, a grapheme or a surrogate pair). */
export function cutAtWord(text, max) {
    const s = String(text ?? '').trim();
    const gs = graphemes(s);
    if (gs.length <= max) return s;
    const w = SPACELESS.test(s) ? seg('word') : null;
    if (w) {
        let out = '';
        let n = 0;
        for (const x of w.segment(s)) {
            const k = graphemes(x.segment).length;
            if (n + k > max) break;
            out += x.segment;
            n += k;
        }
        if (out.trim()) return out.trim();
    }
    const cut = gs.slice(0, max).join('');
    const space = cut.search(/\s\S*$/);
    // when the cut falls inside a word that is not the first, back up to the previous space
    if (/\S/.test(gs[max] ?? '') && space > 0) return cut.slice(0, space).trim();
    return cut.trim();
}

// Acronyms and product spellings that casing must not touch. English prompts keep every all-caps word as typed anyway (that is what the
// function always did); this list matters where a rule would lower it (Turkish casing) and for names typed with a lowercase first letter.
const KNOWN_ACRONYMS = new Set(['PDF', 'QR', 'AI', 'URL', 'API', 'ID', 'UI', 'UX', 'SMS', 'GPS', 'USB', 'NFC', 'CV', 'PC', 'TV', 'ADHD', 'BMI', 'CRM', 'ERP', 'SEO', 'CSV', 'JSON', 'HTML', 'CSS', 'PIN', 'VPN', 'WIFI', 'OCR', 'GPT', 'LLM', 'SQL', 'FAQ', 'KPI', 'POS', 'RSS', 'HR', 'VR', 'AR', 'IT', 'EU', 'UK', 'US', 'USA', 'UPI', 'PIX']);
const PRODUCT_CASING = new Set(['iOS', 'iPhone', 'iPad', 'iPadOS', 'iMac', 'iPod', 'iCloud', 'iTunes', 'iMessage', 'macOS', 'watchOS', 'tvOS', 'eBay', 'eSIM', 'mPesa']);
// Words that mark a prompt as written in another language. Without one of them (and without a non-ASCII letter) the prompt is treated as
// English and keeps exactly the rules it always had, so English titles do not change.
const FOREIGN_MARKERS = new Set(['de', 'del', 'los', 'las', 'una', 'unos', 'unas', 'para', 'que', 'mis', 'uma', 'das', 'meu', 'minha', 'une', 'pour', 'avec', 'dans', 'untuk', 'dengan', 'yang', 'saya', 'bir', 'icin', 'ile', 've', 'uygulama', 'aplikasi', 'buat', 'crea', 'crie', 'cree', 'cria', 'fais', 'erstelle', 'ki', 'ka', 'ke', 'liye', 'banao']);
const LEGACY_DANGLING = new Set(['a', 'an', 'the', 'in', 'to', 'of', 'for', 'with', 'and', 'or', 'on', 'at', 'by', 'as', 'my', 'your', 'is', 'are', 'that', 'which', 'where']);
const NON_ASCII_LETTER = /(?![\x00-\x7F])\p{L}/u;

/** True when the prompt reads as English (or any ASCII text with no sign of another language): the original rules apply unchanged. */
function isEnglishLike(text) {
    const head = String(text).trim().split(/\s+/).slice(0, 12);
    if (head.some((w) => NON_ASCII_LETTER.test(w))) return false;
    return !head.some((w) => FOREIGN_MARKERS.has(w.toLowerCase().replace(/[^a-z]/g, '')));
}

const isAllCaps = (w, locale) => w.length > 1 && w === w.toLocaleUpperCase(locale) && w !== w.toLocaleLowerCase(locale);

function capitalize(word, locale) {
    if (PRODUCT_CASING.has(word)) return word;
    const [first, ...rest] = graphemes(word, locale);
    if (!first) return word;
    // All-caps words stay as typed ("PDF", "QR", "ADHD"). The one language that needs a rule is Turkish: "İSTANBUL" has to be lowered with
    // dotted/dotless i or it becomes "i̇stanbul", so a long all-caps word (or one with İ) is lowered there; short ones and known acronyms stay.
    if (locale === 'tr' && isAllCaps(word, locale) && !KNOWN_ACRONYMS.has(word) && (/İ/.test(word) || word.length > 4)) {
        return capitalize(word.toLocaleLowerCase(locale), locale);
    }
    return first.toLocaleUpperCase(locale) + rest.join('');
}

export function deriveTitle(prompt) {
    const raw = String(prompt ?? '').replace(BAD_CHARS, ' ').trim();
    const stripped = raw
        // The article must be a whole word: without the trailing \s+, "an" lost only its "a" and "Build an expense tracker" became "N Expense Tracker".
        .replace(/^(?:build|create|make|design|develop)\s+(?:(?:me\s+)?(?:an?|the)\s+)?/i, '')
        .replace(/\s+(?:with|that|where|which|for|using|featuring|including|and\s+a)\s+.*/i, '');
    if (isEnglishLike(raw)) {
        // English: the original rule, word for word (first five words, the same dangling list, first letter up, the rest as typed).
        const words = stripped.split(/\s+/).slice(0, 5);
        while (words.length > 1 && LEGACY_DANGLING.has(words[words.length - 1].toLowerCase())) words.pop();
        const title = cutText(words.join(' '), MAX_TITLE) || 'My App';
        return title.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    }
    const clause = stripped.split(CLAUSE_END)[0].trim();
    const locale = caseLocale(raw);
    let title;
    if (SPACELESS.test(clause)) {
        title = cutAtWord(clause, 16); // no spaces to split on: cut at a word boundary found by Intl.Segmenter
    } else {
        const words = clause.split(/\s+/).filter(Boolean).slice(0, 5);
        while (words.length > 1 && DANGLING.has(words[words.length - 1].toLocaleLowerCase(locale))) words.pop();
        title = cutAtWord(words.map((w) => capitalize(w, locale)).join(' '), MAX_TITLE);
    }
    return title || 'My App';
}

// A new app may name itself (worker DESIGN_RULES_ENABLED: a short brand name in <meta name="application-name"> of index.html). That name
// replaces the title cut from the prompt, so My Apps shows "Honeycrumb" instead of "A Small Shop Page". Only for a new build; a later
// change or a title the creator typed never changes this way. Null when the app names nothing usable.

const APP_NAME_META = /<meta\s+[^>]*name\s*=\s*["']application-name["'][^>]*>/i;
const META_CONTENT = /content\s*=\s*["']([^"']{1,80})["']/i;

export function brandFromHtml(html) {
    const tag = typeof html === 'string' ? APP_NAME_META.exec(html)?.[0] : null;
    const raw = tag && META_CONTENT.exec(tag)?.[1];
    if (!raw) return null;
    const name = raw.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/[<>{}\\]/g, '').replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 30) return null;
    if (/^(my app|vibebuild|app|untitled|name)$/i.test(name)) return null;
    return name;
}

export function brandTitleFromBundle(bundleBase64) {
    const f = readRootFile(bundleBase64, 'index.html', 600000);
    return f.status === 'found' ? brandFromHtml(f.text) : null;
}
