// Closed vocabularies for the language-first entry measurement (docs/language-first-chips.md). Only these values can reach the
// app_events table: a prompt, a chip label or any other free text cannot be stored.

/** How the first words of a build were produced. `edited-chip`: a chip was tapped and the text was then changed. */
export const PROMPT_SOURCES = Object.freeze(['chip', 'typed', 'edited-chip']);

/**
 * Chip ids: `<locale>_<idea>`. The locale part is the chip set (web/src/lib/localeChips.ts), the idea part the kind of app.
 * `suggested` is any chip from the generic suggestion list, `template` a starter template card.
 */
export const CHIP_LOCALES = Object.freeze(['en', 'es419', 'ptbr', 'id', 'hinglish', 'hi', 'ar', 'tr', 'vi']);
export const CHIP_IDEAS = Object.freeze(['orders', 'prices', 'booking', 'schedule', 'sales', 'khata', 'attendance']);
export const CHIP_IDS = Object.freeze([
    'suggested', 'template',
    ...CHIP_LOCALES.flatMap((l) => CHIP_IDEAS.map((i) => `${l}_${i}`)),
]);

/** The language of the prompt text (script and stopword rules, lib/promptTags.js detectPromptLang). `hi-Latn` is Hinglish. */
export const PROMPT_LANGS = Object.freeze([
    'en', 'es', 'pt', 'fr', 'de', 'tr', 'id', 'vi', 'hi', 'hi-Latn', 'ar', 'fa', 'ur', 'he', 'ru', 'uk', 'ko', 'ja', 'zh', 'th', 'other', 'und',
]);

/** The flag. Exactly the string "true" turns the measurement on; anything else (unset, "1", "TRUE", " true") leaves every build as it was. */
export const languageFirstOn = (env = process.env) => !!env && env.LANGUAGE_FIRST_ENABLED === 'true';

// ---- prompt language: the same script + stopword rules as the cohort scripts (no dependency, no model call) ----------------------

// Stopword sets for the Latin-script languages. A word counts once per occurrence; the language with the most hits wins and English
// wins a tie. Short prompts with no hit stay 'other'. `hinglish` is Hindi written in Latin letters.
const STOP = Object.freeze({
    en: 'the and with for app build create make that can want you a to of my me',
    es: 'una para que con crear hacer quiero aplicación aplicacion el los las un mi de la',
    pt: 'um uma para com criar fazer aplicativo quero você voce não nao de meu minha os as',
    fr: 'une pour avec créer creer application les des je un le la',
    id: 'buatkan aplikasi yang dan untuk dengan saya aku buat bisa ada dari ini di',
    tr: 'bir ve için icin uygulama yap istiyorum ile bana olsun',
    de: 'eine und für fur erstelle mit der die das',
    vi: 'tôi toi một mot và va có co cho của cua ứng tạo ung dung tao',
    hinglish: 'hai kya ka ki ke mujhe banao banado chahiye ek aur mera meri se karo karna wala wali bana dikhao dukan me mein ko jo nahi bhi',
});
const STOP_SETS = Object.freeze(Object.fromEntries(Object.entries(STOP).map(([k, v]) => [k, new Set(v.split(' '))])));

const SCRIPTS = Object.freeze([
    ['hangul', /\p{Script=Hangul}/u], ['han', /\p{Script=Han}/u], ['kana', /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
    ['arabic', /\p{Script=Arabic}/u], ['cyrillic', /\p{Script=Cyrillic}/u], ['devanagari', /\p{Script=Devanagari}/u],
    ['thai', /\p{Script=Thai}/u], ['hebrew', /\p{Script=Hebrew}/u], ['latin', /\p{Script=Latin}/u],
]);

/** The language label of a prompt: one of PROMPT_LANGS. Never throws; the text is read, never kept. */
export function detectPromptLang(text) {
    try {
        const s = String(text ?? '').slice(0, 2000);
        const count = Object.fromEntries(SCRIPTS.map(([k]) => [k, 0]));
        let total = 0;
        for (const ch of s) {
            if (!/\p{L}/u.test(ch)) continue;
            for (const [k, re] of SCRIPTS) if (re.test(ch)) { count[k]++; total++; break; }
        }
        if (total === 0) return 'und';
        const top = Object.keys(count).reduce((a, b) => (count[b] > count[a] ? b : a));
        if (count.kana > 0.1 * total) return 'ja';
        if (top === 'kana') return 'ja';
        if (top === 'hangul') return 'ko';
        if (top === 'han') return 'zh';
        if (top === 'arabic') return /[پچگژ]/.test(s) ? 'fa' : /[ٹڈڑںے]/.test(s) ? 'ur' : 'ar';
        if (top === 'cyrillic') return /[їєґ]/.test(s) ? 'uk' : 'ru';
        if (top === 'devanagari') return 'hi';
        if (top === 'thai') return 'th';
        if (top === 'hebrew') return 'he';
        const words = s.toLowerCase().match(/[\p{L}']+/gu) || [];
        const hits = Object.fromEntries(Object.entries(STOP_SETS).map(([k, set]) => [k, words.filter((w) => set.has(w)).length]));
        let best = Object.keys(hits).reduce((a, b) => (hits[b] > hits[a] ? b : a));
        if (hits[best] === 0) return 'other';
        if (hits.en >= hits[best]) best = 'en';
        return best === 'hinglish' ? 'hi-Latn' : best;
    } catch { return 'und'; }
}

// ---- chip versus typed ----------------------------------------------------------------------------------------------------------

/**
 * The prompt_source / chip_id props for a new build. A client that reports its own source (the web app, flag on) is believed for
 * the values on the closed lists and nothing else. Without a report, a prompt that is exactly a known suggestion is a chip
 * (chip_id `suggested`); anything else is left UNSET, not "typed": an old client's chip tap that the server cannot recognise must
 * not be counted as typing.
 */
export function classifyPromptSource({ source, chipId, prompt, isKnownChip } = {}) {
    if (typeof source === 'string' && PROMPT_SOURCES.includes(source)) {
        const out = { prompt_source: source };
        if (source !== 'typed' && typeof chipId === 'string' && CHIP_IDS.includes(chipId)) out.chip_id = chipId;
        return out;
    }
    try {
        if (typeof prompt === 'string' && typeof isKnownChip === 'function' && isKnownChip(prompt)) return { prompt_source: 'chip', chip_id: 'suggested' };
    } catch { /* unknown stays unknown */ }
    return {};
}

/** All three tags for a NEW build start, or null when the flag is off (the caller then adds nothing). */
export function tagsForNewBuild({ env = process.env, body, prompt, isKnownChip } = {}) {
    if (!languageFirstOn(env)) return null;
    return { ...classifyPromptSource({ source: body?.promptSource, chipId: body?.chipId, prompt, isKnownChip }), prompt_lang: detectPromptLang(prompt) };
}

/** The chip_tapped row for POST /api/events/chip, or null when the flag is off or the body is not a known chip. `source` is the client platform. */
export function chipTapEvent({ env = process.env, body, source } = {}) {
    if (!languageFirstOn(env)) return null;
    const chipId = body?.chipId;
    if (typeof chipId !== 'string' || !CHIP_IDS.includes(chipId)) return null;
    return { event: 'chip_tapped', props: { chip_id: chipId, lang: body?.lang, source } };
}
