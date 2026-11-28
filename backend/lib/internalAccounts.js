// Which accounts are ours (owner, staff, test labs), so growth numbers can leave them out. About a third of projects were ours
// before this existed.
//
// Nothing about who is internal is written in the code. The list comes from two places that are combined:
//   1. environment variables, comma separated (set on the host, never committed):
//        INTERNAL_ACCOUNT_USER_IDS        exact user ids (also Telegram's tg_<id> accounts)
//        INTERNAL_ACCOUNT_EMAILS          exact email addresses
//        INTERNAL_ACCOUNT_EMAIL_DOMAINS   domains, matched after the @
//        INTERNAL_ACCOUNT_EMAIL_CONTAINS  substrings of an address (test-lab accounts, "+test" aliases)
//   2. the table public.vibebuild_internal_accounts (kind, value), read at most every 5 minutes and skipped when it does not
//      exist yet. The backfill SQL file reads the same table, so one list serves both the live flag and the historic rows.
// Matching is plain strings, never regular expressions, so a typo in a value cannot break or slow the signup.

export const KINDS = Object.freeze(['user_id', 'email', 'email_domain', 'email_contains']);
const ENV_KEYS = { user_id: 'INTERNAL_ACCOUNT_USER_IDS', email: 'INTERNAL_ACCOUNT_EMAILS', email_domain: 'INTERNAL_ACCOUNT_EMAIL_DOMAINS', email_contains: 'INTERNAL_ACCOUNT_EMAIL_CONTAINS' };

const split = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

function emptyLists() { return { user_id: new Set(), email: new Set(), email_domain: new Set(), email_contains: new Set() }; }

function add(lists, kind, value) {
    if (!KINDS.includes(kind) || typeof value !== 'string') return;
    const v = value.trim();
    if (!v || v.length > 255) return;
    lists[kind].add(kind === 'user_id' ? v : v.toLowerCase().replace(/^@/, ''));
}

function fromEnv(env) {
    const lists = emptyLists();
    for (const kind of KINDS) for (const v of split(env?.[ENV_KEYS[kind]])) add(lists, kind, v);
    return lists;
}

/** Pure: is this account on the lists. */
export function matches(lists, { userId, email } = {}) {
    if (typeof userId === 'string' && lists.user_id.has(userId)) return true;
    const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!e) return false;
    if (lists.email.has(e)) return true;
    const at = e.lastIndexOf('@');
    if (at >= 0 && lists.email_domain.has(e.slice(at + 1))) return true;
    for (const part of lists.email_contains) if (e.includes(part)) return true;
    return false;
}

/**
 * @param {{ env?: object, getClient?: () => any, ttlMs?: number, now?: () => number }} deps
 * @returns {{ isInternal: (who: {userId?: string, email?: string}) => Promise<boolean>, isInternalSync: (who: object) => boolean }}
 */
export function createInternalMatcher({ env = process.env, getClient = () => null, ttlMs = 5 * 60_000, now = Date.now } = {}) {
    let table = emptyLists();
    let loadedAt = -Infinity;
    let loading = null;

    async function refresh() {
        try {
            const client = getClient();
            if (!client) return;
            const { data, error } = await client.from('vibebuild_internal_accounts').select('kind, value').limit(1000);
            if (error) return; // table missing or unreadable: the env lists still apply
            const lists = emptyLists();
            for (const r of Array.isArray(data) ? data : []) add(lists, r?.kind, r?.value);
            table = lists;
        } catch { /* keep the previous list */ } finally { loadedAt = now(); }
    }

    const check = (who) => {
        const e = fromEnv(env);
        return matches(e, who) || matches(table, who);
    };

    return {
        isInternalSync: check,
        async isInternal(who) {
            try {
                if (now() - loadedAt > ttlMs) { loading ||= refresh().finally(() => { loading = null; }); await loading; }
                return check(who);
            } catch { return false; }
        },
    };
}
