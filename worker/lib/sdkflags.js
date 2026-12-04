// The browser SDK (assets/vibe.js) carries an optional block that only makes sense when the matching platform feature is switched on:
//   vibe.auth.requestCode / verifyCode  (AUTH_CODE_ENABLED: the proxy's AUTH_CODE_ENABLED must be on too)
// With the flag off the block is cut out, so the SDK an app ships with is byte-for-byte the one it shipped with before the block
// existed. An app that already calls them keeps the block either way: a change must never take its sign-in away.
const AUTH_CODE = /  \/\* BEGIN vibe\.auth\.code \*\/[\s\S]*?\/\* END vibe\.auth\.code \*\/\n/;
const AUTH_CODE_CALL = /\bvibe\.auth\.(?:requestCode|verifyCode)\b/;

export function withSdkFlags(sdk, { authCode = false } = {}) {
    if (typeof sdk !== 'string') return sdk;
    return authCode ? sdk : sdk.replace(AUTH_CODE, '');
}

export function usesAuthCode(files) {
    return Object.entries(files || {}).some(([p, c]) => /\.(html?|js|mjs)$/i.test(p) && p.split('/').pop() !== 'vibe.js' && typeof c === 'string' && AUTH_CODE_CALL.test(c));
}

/** Exactly "true" turns a flag on; anything else (unset, "1", "TRUE", " true") is off. */
export const flagOn = (env, name) => !!env && env[name] === 'true';

export const AUTH_CODE_RULES = `
## Sign-in by emailed code (vibe.auth.requestCode / verifyCode)
Use it INSTEAD of the sign-in link when the app is meant to run as an installed Android app or inside another app's browser (a link opens a browser, not the app), or when the creator asks for a code. Otherwise vibe.auth.signIn(email) stays the default.
- vibe.auth.requestCode(email) emails a 6-digit code (works once, 10 minutes) and resolves { ok: true }. Then show one input for the code (inputmode="numeric", autocomplete="one-time-code", maxlength 6) and a "Verify" button.
- vibe.auth.verifyCode(email, code) resolves the signed-in { id, email } and vibe.auth.onChange fires, exactly like a link sign-in. Errors: err.code "invalid_code" (wrong, expired, used or tried too often: show "That code did not work. Check it, or ask for a new one"), "rate_limited" (err.status 429, from either call: too many tries or too many codes asked for, show "Too many tries, wait a while and try again").
- Keep the email the person typed in a variable for verifyCode; never log or store the code. Offer "Send a new code" (calls requestCode again, at most a few times an hour).
`;
export const withAuthCodeRules = (rules, enabled) => (enabled ? `${rules}\n${AUTH_CODE_RULES}` : rules);
