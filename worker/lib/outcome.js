// One JSON line per build, on every exit path, so completion rate and failure causes are measurable.
import fs from 'node:fs';

export const RESULTS = ['ok', 'no_files', 'check_failed', 'scan_failed', 'provider_error', 'timeout', 'declined_text', 'budget', 'cli_failed', 'cli_no_app'];

export function makeOutcomeLogger({ file = process.env.OUTCOME_LOG, write = (s) => console.log(s) } = {}) {
    return function logOutcome(rec) {
        const result = RESULTS.includes(rec.result) ? rec.result : 'provider_error';
        const line = JSON.stringify({ ts: new Date().toISOString(), event: 'build_outcome', ...rec, result });
        write(line);
        if (file) { try { fs.appendFileSync(file, line + '\n'); } catch { /* logging must never break a build */ } }
        return line;
    };
}

const SCRIPT_TESTS = [
    ['arabic', /\p{Script=Arabic}/gu], ['hebrew', /\p{Script=Hebrew}/gu], ['devanagari', /\p{Script=Devanagari}/gu], ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu],
    ['cyrillic', /\p{Script=Cyrillic}/gu], ['thai', /\p{Script=Thai}/gu], ['bengali', /\p{Script=Bengali}/gu], ['tamil', /\p{Script=Tamil}/gu], ['greek', /\p{Script=Greek}/gu],
    ['latin', /\p{Script=Latin}/gu],
];
/** The script most of the request's letters are written in: a coarse stand-in for its language (Latin covers English, Spanish, Turkish, ...). */
export function promptScript(prompt) {
    const text = String(prompt ?? '');
    let best = 'none';
    let most = 0;
    for (const [name, re] of SCRIPT_TESTS) {
        const n = (text.match(re) || []).length;
        if (n > most) { most = n; best = name; }
    }
    return best;
}

/**
 * Fields added to every outcome line so a canary can be read: the project id (the key the locale share is grouped by, and the join key
 * to the API's build events, which carry the plan version), whether the build was in the locale-rules share (explicit false, not
 * absent), and the request's script. The request text itself is never logged.
 */
export function outcomeMeta({ direct, projectId, prompt, run }) {
    return {
        projectId: typeof projectId === 'string' && projectId ? projectId.slice(0, 64) : undefined,
        ...(direct ? { locale: run?.locale === true } : {}),
        promptScript: promptScript(prompt),
    };
}
