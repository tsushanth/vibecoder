// The browser SDK (assets/vibe.js) carries an optional block that only makes sense when the matching platform feature is switched on:
//   vibe.auth.requestCode / verifyCode  (AUTH_CODE_ENABLED: the proxy's AUTH_CODE_ENABLED must be on too)
//   vibe.auth.signInWithGoogle / googleAvailable / googleError  (AUTH_GOOGLE_ENABLED: the proxy's GOOGLE_AUTH_ENABLED must be on too)
//   vibe.auth.isMaker  (MAKER_ROLE_ENABLED: the proxy's MAKER_ROLE_ENABLED must be on too)
//   vibe.db.from(t).submit / receipt  (SUBMIT_ENABLED: the proxy's SUBMIT_ENABLED must be on too)
//   vibe.ai.see  (AI_VISION_ENABLED: the proxy's AI_VISION_ENABLED and its own OpenRouter key must be in place too)
// With the flag off the block is cut out, so the SDK an app ships with is byte-for-byte the one it shipped with before the block
// existed. An app that already calls them keeps the block either way: a change must never take its sign-in away.
const AUTH_CODE = /  \/\* BEGIN vibe\.auth\.code \*\/[\s\S]*?\/\* END vibe\.auth\.code \*\/\n/;
const AUTH_CODE_CALL = /\bvibe\.auth\.(?:requestCode|verifyCode)\b/;
const AUTH_GOOGLE = /  \/\* BEGIN vibe\.auth\.google \*\/[\s\S]*?\/\* END vibe\.auth\.google \*\/\n/;
const AUTH_GOOGLE_CALL = /\bvibe\.auth\.(?:signInWithGoogle|googleAvailable|googleError)\b/;
const AUTH_MAKER = /  \/\* BEGIN vibe\.auth\.maker \*\/[\s\S]*?\/\* END vibe\.auth\.maker \*\/\n/;
const AUTH_MAKER_CALL = /\bvibe\.auth\.isMaker\b/;
const DB_SUBMIT = /  \/\* BEGIN vibe\.db\.submit \*\/[\s\S]*?\/\* END vibe\.db\.submit \*\/\n/;
const AI_VISION = /  \/\* BEGIN vibe\.ai\.vision \*\/[\s\S]*?\/\* END vibe\.ai\.vision \*\/\n/;
const AI_VISION_CALL = /\bvibe\.ai\.see\b/;
const DB_SUBMIT_CALL = /\.(?:submit|receipt)\(\s*[{a-zA-Z_$]/; // a form element's own submit() takes no argument

export function withSdkFlags(sdk, { authCode = false, authGoogle = false, maker = false, submit = false, vision = false } = {}) {
    if (typeof sdk !== 'string') return sdk;
    let out = authCode ? sdk : sdk.replace(AUTH_CODE, '');
    if (!authGoogle) out = out.replace(AUTH_GOOGLE, '');
    if (!maker) out = out.replace(AUTH_MAKER, '');
    if (!submit) out = out.replace(DB_SUBMIT, '');
    if (!vision) out = out.replace(AI_VISION, '');
    return out;
}

const appCode = (files, re) => Object.entries(files || {}).some(([p, c]) => /\.(html?|js|mjs)$/i.test(p) && p.split('/').pop() !== 'vibe.js' && typeof c === 'string' && re.test(c));
export const usesAuthCode = (files) => appCode(files, AUTH_CODE_CALL);
export const usesAuthGoogle = (files) => appCode(files, AUTH_GOOGLE_CALL);
export const usesMaker = (files) => appCode(files, AUTH_MAKER_CALL);
export const usesSubmit = (files) => appCode(files, DB_SUBMIT_CALL);
export const usesVision = (files) => appCode(files, AI_VISION_CALL);
/** Photo questions in generated apps (vibe.ai.see): exactly "true" on the worker, and only with the proxy on. */
export const visionOn = (env = process.env) => !!env && env.AI_VISION_ENABLED === 'true' && env.VIBE_PROXY_ENABLED === 'true';
/** The anonymous submit mode (orders, bookings, contact messages without sign-in): exactly "true" is on. */
export const submitOn = (env = process.env) => !!env && env.SUBMIT_ENABLED === 'true';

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

export const AUTH_GOOGLE_RULES = `
## Sign-in with Google (vibe.auth.signInWithGoogle)
When the app has sign-in, the sign-in screen is:
1. A heading with the app's own name: "Sign in to <App name>" (the real name of this app, never "VibeBuild", a placeholder or an id).
2. A "Continue with Google" button (white, with the Google "G" mark as inline SVG, the text exactly "Continue with Google"), shown ONLY when vibe.auth.googleAvailable is true. Its click calls vibe.auth.signInWithGoogle(): the page leaves for Google and comes back signed in, so wait on vibe.auth.ready and vibe.auth.onChange as for a link sign-in. Never call it on page load, only from that click.
3. Below it, "or" and the emailed-code sign-in (an email field, then the 6-digit code), which is always shown and is the only option when vibe.auth.googleAvailable is false (Google refuses to sign in inside an installed Android app or an in-app browser).
- After the page loads, if vibe.auth.googleError is set, show one short line above the buttons: "cancelled" -> "Google sign-in was cancelled.", anything else -> "Google sign-in did not work. Try again or use the emailed code."
- Do not write your own Google OAuth code, client ids or Google script tags; the platform handles it.
`;
export const withAuthGoogleRules = (rules, enabled) => (enabled ? `${rules}\n${AUTH_GOOGLE_RULES}` : rules);
