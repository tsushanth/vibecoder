import { detectPromptLang } from './promptLang.js';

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
/** Which landing-page arm a visitor was in: `chips` (saw the language set) or `control` (saw the usual chips). Sent with a build that began on the landing page. */
export const LANDING_ARMS = Object.freeze(['chips', 'control']);
export const CHIP_IDS = Object.freeze([
    'suggested', 'template',
    ...CHIP_LOCALES.flatMap((l) => CHIP_IDEAS.map((i) => `${l}_${i}`)),
]);

/** The language of the prompt text (script and stopword rules, lib/promptTags.js detectPromptLang). `hi-Latn` is Hinglish. */
export const PROMPT_LANGS = Object.freeze([
    'en', 'es', 'pt', 'fr', 'it', 'de', 'nl', 'pl', 'tr', 'id', 'ms', 'vi', 'hi', 'hi-Latn', 'ar', 'fa', 'ur', 'he', 'ru', 'uk', 'ko', 'ja', 'zh', 'th',
    'bn', 'ta', 'te', 'el',
    // not told: Latin script with no confident language / Arabic script with no Urdu or Persian marker and an Urdu-or-Persian-style letter /
    // a script with no label here / no letters at all
    'other', 'ar-script', 'other-script', 'und',
]);

/** The flag. Exactly the string "true" turns the measurement on; anything else (unset, "1", "TRUE", " true") leaves every build as it was. */
export const languageFirstOn = (env = process.env) => !!env && env.LANGUAGE_FIRST_ENABLED === 'true';

// ---- prompt language: lib/promptLang.js ----------------------------------------------------------------------------------------------
export { detectPromptLang };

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
    const tags = { ...classifyPromptSource({ source: body?.promptSource, chipId: body?.chipId, prompt, isKnownChip }), prompt_lang: detectPromptLang(prompt) };
    if (typeof body?.landingArm === 'string' && LANDING_ARMS.includes(body.landingArm)) tags.lf_arm = body.landingArm;
    return tags;
}

/**
 * The row for POST /api/events/chip, or null when the flag is off or the body is not usable. Two kinds:
 *   { chipId }  a chip was tapped            -> chip_tapped   { chip_id, lang, source }
 *   { shown }   a chip set was shown (once per page view) -> chip_set_shown { chip_set, lang, source }
 * `source` is the client platform.
 */
export function chipEvent({ env = process.env, body, source } = {}) {
    if (!languageFirstOn(env)) return null;
    const chipId = body?.chipId;
    if (typeof chipId === 'string' && CHIP_IDS.includes(chipId)) return { event: 'chip_tapped', props: { chip_id: chipId, lang: body?.lang, source } };
    const shown = body?.shown;
    if (chipId === undefined && typeof shown === 'string' && CHIP_LOCALES.includes(shown)) return { event: 'chip_set_shown', props: { chip_set: shown, lang: body?.lang, source } };
    return null;
}
