// vibe.verify unlock, per app. The platform proxy answers vibe.verify calls for a published app only when (1) the deployed app actually
// uses vibe.verify ("declared") and (2) its CREATOR is verified (a confirmed email or a confirmed phone). Only both together set the
// proxy's `unlocked` for that one app, because the providers behind it (email verification, web search) cost money per call and must not
// be reachable through every app of a verified creator, nor through a throwaway account.
//  - at deploy: the bundle is read for vibe.verify and both facts are written (syncVerifyForDeploy);
//  - every 15 minutes (tier sweep): `declared` is kept, the creator's verification is re-read, and `unlocked` follows it (syncVerifyUnlockForUser).
// All of it is OFF unless VIBE_VERIFY_ENABLED is exactly "true" on this API, so today the sweep and the deploy make no extra call.
// Best effort: a problem is logged by code only and never fails a deploy or the sweep.
import { readRootFile } from '../lib/bundleZip.js';

const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/;
const USES_VERIFY = /\bvibe\.verify\b/;
// Root-level files only (the bundle reader does not walk folders); an app that keeps its code deeper is not detected and stays locked.
const CODE_FILES = ['index.html', 'app.js', 'script.js', 'main.js', 'index.js'];
const MAX_FILE_BYTES = 1_000_000;

export const verifyFlagOn = (env = process.env) => env.VIBE_VERIFY_ENABLED === 'true';

/** A real, confirmed address or number. Anonymous sign-ins and unconfirmed sign-ups are not verified. */
export function creatorIsVerified(user) {
    if (!user || typeof user !== 'object') return false;
    if (user.is_anonymous === true || user.app_metadata?.provider === 'anonymous') return false;
    return Boolean(user.email_confirmed_at) || Boolean(user.phone_confirmed_at);
}

/** Does the deployed app's code (root files of its zip bundle) mention vibe.verify? */
export function bundleUsesVerify(bundleBase64) {
    for (const name of CODE_FILES) {
        const f = readRootFile(bundleBase64, name, MAX_FILE_BYTES);
        if (f.status === 'found' && USES_VERIFY.test(f.text)) return true;
    }
    return false;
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
