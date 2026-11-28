// Deterministic quality checks for apps built for non-English users. Each check returns plain sentences the fix pass can act on.
// They are advisories (see generate.js): they never fail a build. Each item of the plan registers its check here.
import { paymentAdvisories } from './payments.js';
import { languageAdvisories } from './language.js';
import { leaderboardAdvisories } from './leaderboard.js';
import { commerceAdvisories, repairPlaceholderPhones } from './commerce.js';

export const CHECKS = [commerceAdvisories, leaderboardAdvisories, languageAdvisories, paymentAdvisories];

/** @param {Record<string,string>} files @param {{prompt?:string}} ctx @returns {string[]} */
export function localeAdvisories(files, ctx = {}) {
    const out = [];
    for (const check of CHECKS) {
        try { out.push(...check(files, ctx)); } catch { /* a check bug must never break a build */ }
    }
    return out;
}

/** Deterministic repairs applied to the final files of a build (never to a failed one). Each takes (files, ctx) and returns files. */
export const REPAIRS = [repairPlaceholderPhones];

export function localeRepair(files, ctx = {}) {
    let out = files;
    for (const fix of REPAIRS) {
        try { out = fix(out, ctx) || out; } catch { /* keep the files as they were */ }
    }
    return out;
}
