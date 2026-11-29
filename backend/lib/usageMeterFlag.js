// The one switch for the visible usage meter and the "when does it reset" hints on 429 answers (VIBEBUILD_USAGE_METER).
// Off unless explicitly on, so a deploy of this code changes nothing until the variable is set. Kept in its own file so the cost guard can
// read it without importing the database client.
const ON_WORDS = new Set(['1', 'on', 'true', 'yes']);

export function usageMeterEnabled(env = process.env) {
    return ON_WORDS.has(String(env?.VIBEBUILD_USAGE_METER ?? '').trim().toLowerCase());
}
