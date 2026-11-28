// Extra generation rules for people outside the English-speaking market (owner-contact orders, honest payments, opt-in
// third-party calls, language / RTL / formatting). They change what every build is told, so they ship behind a percentage:
//   LOCALE_RULES_PERCENT=0..100 (environment, default 0 = off), or a one-line file named by LOCALE_RULES_FILE that wins over
//   the environment and is read on every build, so the share can be lowered to 0 without restarting the worker.
// A project keeps its group (hash of its id), so a tweak is built with the same rules as the first build.
import fs from 'node:fs';

/** Sections appended to the rules, in order. Each item of the plan adds its own entry; an entry is plain text. */
export const SECTIONS = {};

/** Replaces text inside the base rules. Each entry: { find: RegExp, with: string, name }. A replacement that finds nothing is a bug (tests). */
export const REPLACEMENTS = [];

const toPercent = (v) => {
    const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').trim());
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
};

/** The share of builds that get the locale rules: the file if it exists, else the environment value. Unreadable content = 0. */
export function readPercent({ env = process.env.LOCALE_RULES_PERCENT, file = process.env.LOCALE_RULES_FILE } = {}) {
    if (file) {
        try { return toPercent(fs.readFileSync(file, 'utf8')); } catch { /* no file: use the environment */ }
    }
    return toPercent(env);
}

function bucket(key) {
    let h = 2166136261; // FNV-1a
    for (const ch of String(key)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
    return h % 100;
}

/** True when this project is in the share. `percent` is a number or numeric text; without a key the random source decides. */
export function localeRulesEnabled({ percent = readPercent(), key, rand = Math.random } = {}) {
    const p = toPercent(percent);
    if (p <= 0) return false;
    if (p >= 100) return true;
    return (key ? bucket(key) : rand() * 100) < p;
}

/** The rules text for a build: unchanged when off. */
export function applyLocaleRules(rules, enabled) {
    if (!enabled) return rules;
    let out = rules;
    for (const r of REPLACEMENTS) out = out.replace(r.find, r.with);
    const extra = Object.values(SECTIONS).filter((s) => typeof s === 'string' && s.trim());
    return extra.length ? `${out}\n${extra.join('\n')}` : out;
}
