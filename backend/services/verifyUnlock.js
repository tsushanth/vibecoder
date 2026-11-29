// vibe.verify unlock, per app. The platform proxy answers vibe.verify calls for a published app only when (1) the deployed app actually
// uses vibe.verify ("declared") and (2) its CREATOR is verified (a confirmed email or a confirmed phone). Only both together set the
// proxy's `unlocked` for that one app, because the providers behind it (email verification, web search) cost money per call and must not
// be reachable through every app of a verified creator, nor through a throwaway account.
//  - at deploy: every code file of the bundle is read (outside comments) for vibe.verify and both facts are written (syncVerifyForDeploy);
//  - every 15 minutes (tier sweep): `declared` is kept, the creator's verification is re-read, and `unlocked` follows it (syncVerifyUnlockForUser).
// All of it is OFF unless VIBE_VERIFY_ENABLED is exactly "true" on this API, so today the sweep and the deploy make no extra call.
// Best effort: a problem is logged by code only and never fails a deploy or the sweep.
import { readTextFiles } from '../lib/bundleZip.js';

const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/;
const USES_VERIFY = /\bvibe\.verify\b/;
const CODE_FILE = /\.(?:html?|js|mjs)$/i;
const isSdkFile = (name) => /(?:^|\/)vibe(?:-verify)?\.js$/.test(name);   // the platform's own files are not the app's code

export const verifyFlagOn = (env = process.env) => env.VIBE_VERIFY_ENABLED === 'true';

/** A real, confirmed address or number. Anonymous sign-ins and unconfirmed sign-ups are not verified. */
export function creatorIsVerified(user) {
    if (!user || typeof user !== 'object') return false;
    if (user.is_anonymous === true || user.app_metadata?.provider === 'anonymous') return false;
    return Boolean(user.email_confirmed_at) || Boolean(user.phone_confirmed_at);
}

/**
 * Removes comments from JavaScript or HTML text without touching string contents: // and /* *\/ comments are dropped outside strings
 * (so "https://x"; vibe.verify.email() on one line still counts), and <!-- --> blocks are dropped first. Single and double quoted
 * strings end at a line break, so an apostrophe in prose cannot swallow the rest of the file.
 */
export function stripComments(text) {
    const src = String(text).replace(/<!--[\s\S]*?-->/g, ' ');
    let out = ''; let i = 0; let quote = null;
    while (i < src.length) {
        const c = src[i]; const d = src[i + 1];
        if (quote) {
            out += c;
            if (c === '\\') { out += d ?? ''; i += 2; continue; }
            if (c === quote || (c === '\n' && quote !== '`')) quote = null;
            i += 1; continue;
        }
        if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i += 1; continue; }
        if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
        if (c === '/' && d === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; out += ' '; continue; }
        out += c; i += 1;
    }
    return out;
}

/** Does the deployed app's own code (every .html, .js and .mjs file in the bundle, in any folder) use vibe.verify outside comments? */
export function bundleUsesVerify(bundleBase64) {
    const r = readTextFiles(bundleBase64, (name) => CODE_FILE.test(name) && !isSdkFile(name));
    if (r.status !== 'ok') return false;   // unreadable: stay locked
    return r.files.some((f) => USES_VERIFY.test(stripComments(f.text)));
}

async function creatorVerified(supabase, userId) {
    const { data, error } = await supabase.auth.admin.getUserById(userId);
    if (error) throw error;
    return creatorIsVerified(data?.user);
}

/** 'applied' | 'unchanged' | 'skipped' | 'failed'. Writes declared (when given) and unlocked = declared && verified. */
export async function applyVerifyState(proxyAdmin, subdomain, { declared, verified }, log = console.warn) {
    if (!proxyAdmin?.configured || typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) return 'skipped';
    try {
        const cur = await proxyAdmin.getVerify(subdomain);
        const wantDeclared = declared === undefined ? cur?.declared === true : declared === true;
        const wantUnlocked = wantDeclared && verified === true;
        if ((cur?.declared === true) === wantDeclared && (cur?.unlocked === true) === wantUnlocked) return 'unchanged';
        await proxyAdmin.setVerify(subdomain, { declared: wantDeclared, unlocked: wantUnlocked });
        return 'applied';
    } catch (e) {
        if (e?.code === 'unknown_app' || e?.status === 404) return 'skipped';   // not registered with the proxy yet, or the proxy has the feature off (404)
        log(`[verify-unlock] sync failed app=${subdomain} code=${e?.code || 'error'}`);
        return 'failed';
    }
}

/** At deploy: record whether the app uses vibe.verify and unlock it when its creator is verified too. */
export async function syncVerifyForDeploy({ supabase, proxyAdmin, userId, subdomain, bundle, env = process.env, log = console.warn }) {
    if (!verifyFlagOn(env) || !proxyAdmin?.configured || typeof userId !== 'string' || !userId) return 'skipped';
    try {
        const declared = bundleUsesVerify(bundle);
        const verified = declared ? await creatorVerified(supabase, userId) : false;
        return await applyVerifyState(proxyAdmin, subdomain, { declared, verified }, log);
    } catch (e) {
        log(`[verify-unlock] deploy sync failed code=${e?.code || 'error'}`);
        return 'failed';
    }
}

/** Keeps `unlocked` in step with the creator's verification for every active app of one creator (declared is left as deploy set it). */
export async function syncVerifyUnlockForUser({ supabase, proxyAdmin, userId, env = process.env, log = console.warn }) {
    if (!verifyFlagOn(env) || !proxyAdmin?.configured || typeof userId !== 'string' || !userId) return { applied: 0 };
    try {
        const { data: apps, error } = await supabase.from('deployments').select('subdomain').eq('user_id', userId).eq('status', 'active');
        if (error) throw error;
        if (!apps?.length) return { applied: 0 };
        const verified = await creatorVerified(supabase, userId);
        let applied = 0;
        for (const d of apps) if ((await applyVerifyState(proxyAdmin, d.subdomain, { verified }, log)) === 'applied') applied++;
        return { applied };
    } catch (e) {
        log(`[verify-unlock] user sync failed code=${e?.code || 'error'}`);
        return { applied: 0 };
    }
}
