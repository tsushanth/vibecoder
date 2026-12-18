// Tells a maker, once per UTC day, that their apps have used most of the day's AI budget (platform/vibe-proxy/makerBudget.js). The
// proxy queues one notice per maker per day when they pass the warning level; this job sends it on the existing maker channel (a phone
// notice, with the email fallback of services/pushService.js) and marks it sent. A notice is marked sent even when the maker has no
// device, so it is never retried all day. Off when MAKER_AI_NOTICES_ENABLED is exactly "false".

const usd = (micros) => `$${(Math.max(0, Number(micros) || 0) / 1e6).toFixed(2)}`;

/** The notice text. Account ids only reach the push sender; nothing here is logged with them. */
export function makerAiNotice({ spentMicros, budgetMicros }) {
    const pct = budgetMicros > 0 ? Math.min(100, Math.floor((spentMicros / budgetMicros) * 100)) : 100;
    return {
        title: `Your apps used ${pct}% of today's AI budget`,
        body: `${usd(spentMicros)} of ${usd(budgetMicros)} so far today, across all your apps. When it runs out, AI features in your apps pause until 00:00 UTC.`,
    };
}

export async function sendMakerAiNotices({ proxyAdmin, send, log = console.warn }) {
    if (!proxyAdmin?.configured || typeof proxyAdmin.makerAiWarnings !== 'function') return { sent: 0 };
    let list;
    try { list = await proxyAdmin.makerAiWarnings(); } catch (e) {
        if (e?.code !== 'not_found') log(`[maker-ai] list failed code=${e?.code || 'error'}`);
        return { sent: 0 };
    }
    let sent = 0;
    for (const w of list) {
        if (typeof w?.owner !== 'string' || typeof w?.day !== 'string') continue;
        const { title, body } = makerAiNotice(w);
        try { await send(w.owner, title, body, { kind: 'other' }); sent++; } catch { log('[maker-ai] send failed'); }
        try { await proxyAdmin.ackMakerAiWarning(w.owner, w.day); } catch (e) { log(`[maker-ai] ack failed code=${e?.code || 'error'}`); }
    }
    return { sent };
}

export function startMakerAiNotices({ proxyAdmin, send, env = process.env, intervalMs = 5 * 60_000, log = console.warn }) {
    if (env.MAKER_AI_NOTICES_ENABLED === 'false' || !proxyAdmin?.configured) return null;
    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try { await sendMakerAiNotices({ proxyAdmin, send, log }); } finally { running = false; }
    };
    const t = setInterval(() => { void tick(); }, intervalMs); t.unref?.();
    return { tick, stop: () => clearInterval(t) };
}
