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
    'en', 'es', 'pt', 'fr', 'de', 'it', 'tr', 'id', 'vi', 'hi', 'hi-Latn', 'ar', 'fa', 'ur', 'he', 'ru', 'uk', 'ko', 'ja', 'zh', 'th', 'other', 'und',
]);
