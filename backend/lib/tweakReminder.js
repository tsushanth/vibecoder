// One reminder, the day after a person's first ready build, to change it once ("tweak" it). Android only, through the existing push path
// (services/pushService.js, the FCM key already on the API); no new channel, no email.
//
// Who gets it (all must hold; each is a read of app_events or the users row, nothing new is stored):
//   - first_build_completed 23 to 47 hours ago (so "the next day", and nobody from before this feature existed);
//   - no tweak_started / tweak_submitted since;
//   - no tweak_reminder notice before (push_result with push_kind tweak_reminder: one ever);
//   - their app told us notifications are allowed: the latest push_token_registered has notifications_enabled = true. A person who turned
//     notifications off, or an app version that does not report it (and does not know this notice), is never sent one;
//   - a device token exists (the sender does the rest; a dead token is forgotten there).
// The notice is data only: the app builds it in the person's language. Kill switch: TWEAK_REMINDER_MODE=off (default on).
// The reminder in the app itself (next launch, no push needed) is in the Android code and reaches people without a token.

const HOUR = 60 * 60 * 1000;
export const REMINDER_MIN_AGE_H = 23;
export const REMINDER_MAX_AGE_H = 47;
const MAX_PER_SWEEP = 25;

export const reminderMode = (env = process.env) => (String(env.TWEAK_REMINDER_MODE || 'on').toLowerCase() === 'off' ? 'off' : 'on');

/**
 * @param {{ client: any, send: Function, now?: () => number, mode?: () => string, log?: Console }} deps
 *   send(userId, title, body, data, opts) is services/pushService.js sendPushToUser.
 */
export function createTweakReminder({ client, send, now = Date.now, mode = reminderMode, log = console }) {
    const sentThisProcess = new Set();

    const count = async (build) => {
        const { count: n, error } = await build(client.from('app_events').select('id', { count: 'exact', head: true }));
        if (error) throw new Error('read failed');
        return n ?? 0;
    };

    /** Returns { checked, sent }. Never throws. */
    async function sweep() {
        const out = { checked: 0, sent: 0, skipped: mode() === 'off' ? 'off' : undefined };
        try {
            if (mode() === 'off' || !client) return out;
            const t = now();
            const newest = new Date(t - REMINDER_MIN_AGE_H * HOUR).toISOString();
            const oldest = new Date(t - REMINDER_MAX_AGE_H * HOUR).toISOString();
            const { data: firsts, error } = await client.from('app_events').select('user_id, created_at')
                .eq('event', 'first_build_completed').gte('created_at', oldest).lte('created_at', newest)
                .order('created_at', { ascending: true }).limit(200);
            if (error || !Array.isArray(firsts)) return out;

            const seen = new Set();
            for (const row of firsts) {
                if (out.sent >= MAX_PER_SWEEP) break;
                const userId = row?.user_id;
                if (!userId || seen.has(userId) || sentThisProcess.has(userId)) continue;
                seen.add(userId);
                out.checked++;
                try {
                    const since = row.created_at;
                    const tweaked = await count((q) => q.eq('user_id', userId).in('event', ['tweak_started', 'tweak_submitted']).gte('created_at', since));
                    if (tweaked > 0) continue;
                    const reminded = await count((q) => q.eq('user_id', userId).eq('event', 'push_result').eq('props->>push_kind', 'tweak_reminder'));
                    if (reminded > 0) { sentThisProcess.add(userId); continue; }

                    const { data: reg } = await client.from('app_events').select('props').eq('user_id', userId).eq('event', 'push_token_registered')
                        .order('created_at', { ascending: false }).limit(1);
                    if (reg?.[0]?.props?.notifications_enabled !== true) continue;

                    const { data: proj } = await client.from('projects').select('id').eq('creator_id', userId).eq('status', 'ready')
                        .order('created_at', { ascending: false }).limit(1);
                    const projectId = proj?.[0]?.id;

                    sentThisProcess.add(userId); // before the send: one attempt per person even if the send is slow or fails
                    const outcome = await send(userId, 'Tweak your app', 'Make one change to your first app', { kind: 'tweak_reminder', ...(projectId && { projectId }) }, { androidOnly: true, dataOnly: true });
                    if (outcome === 'sent') out.sent++;
                } catch (e) {
                    log.warn?.(`[tweak-reminder] skipped one person: ${e?.message || 'error'}`);
                }
            }
        } catch (e) {
            log.warn?.(`[tweak-reminder] sweep failed: ${e?.message || 'error'}`);
        }
        return out;
    }

    return { sweep, _sent: () => sentThisProcess.size };
}

export function startTweakReminderSweep(reminder, intervalMs) {
    const t = setInterval(() => { void reminder.sweep(); }, intervalMs);
    t.unref?.();
    return t;
}
