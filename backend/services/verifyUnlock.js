// vibe.verify unlock: the platform proxy answers vibe.verify calls for a published app only after its CREATOR is verified (a confirmed
// email or a confirmed phone), because the paid providers behind it (email verification, web search) must not be reachable through
// a throwaway account (services study 2.4 and 4.3). This module copies that fact from Supabase Auth to the proxy's per-app setting
// (POST /admin/apps/:app/verify { unlocked }). Everything is OFF unless VIBE_VERIFY_ENABLED is exactly "true" on this API, so the
// 15-minute tier sweep makes no extra call today. Best effort: a problem is logged by code only and never fails anything.
const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,60}[a-z0-9]$/;

export const verifyFlagOn = (env = process.env) => env.VIBE_VERIFY_ENABLED === 'true';

/** A real, confirmed address or number. Anonymous sign-ins and unconfirmed sign-ups are not verified. */
export function creatorIsVerified(user) {
    if (!user || typeof user !== 'object') return false;
    if (user.is_anonymous === true || user.app_metadata?.provider === 'anonymous') return false;
    return Boolean(user.email_confirmed_at) || Boolean(user.phone_confirmed_at);
}

/** 'applied' | 'unchanged' | 'skipped' | 'failed' */
export async function applyVerifyUnlock(proxyAdmin, subdomain, unlocked, log = console.warn) {
    if (!proxyAdmin?.configured || typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) return 'skipped';
    try {
        const cur = await proxyAdmin.getVerify(subdomain);
        if ((cur?.unlocked === true) === (unlocked === true)) return 'unchanged';
        await proxyAdmin.setVerify(subdomain, { unlocked: unlocked === true });
        return 'applied';
    } catch (e) {
        if (e?.code === 'unknown_app' || e?.status === 404) return 'skipped';   // not registered with the proxy yet, or the proxy has the feature off (404)
        log(`[verify-unlock] sync failed app=${subdomain} code=${e?.code || 'error'}`);
        return 'failed';
    }
}

/** Sets the unlock on every active app of one creator from their current verification. */
export async function syncVerifyUnlockForUser({ supabase, proxyAdmin, userId, env = process.env, log = console.warn }) {
    if (!verifyFlagOn(env) || !proxyAdmin?.configured || typeof userId !== 'string' || !userId) return { applied: 0 };
    try {
        const { data: apps, error } = await supabase.from('deployments').select('subdomain').eq('user_id', userId).eq('status', 'active');
        if (error) throw error;
        if (!apps?.length) return { applied: 0 };
        const { data, error: uerr } = await supabase.auth.admin.getUserById(userId);
        if (uerr) throw uerr;
        const unlocked = creatorIsVerified(data?.user);
        let applied = 0;
        for (const d of apps) if ((await applyVerifyUnlock(proxyAdmin, d.subdomain, unlocked, log)) === 'applied') applied++;
        return { applied };
    } catch (e) {
        log(`[verify-unlock] user sync failed code=${e?.code || 'error'}`);
        return { applied: 0 };
    }
}
