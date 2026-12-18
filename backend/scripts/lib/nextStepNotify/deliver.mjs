// Sends one planned notification. The log row is written BEFORE the send (status pending) under a unique dedupe key, so a crash, a second
// run or two runs at once can never send the same one twice: the second insert is refused and nothing goes out. After the send the row
// becomes sent or failed. A failed row does not use up a cap and does not hold its key (the unique index leaves it out).
import { signToken } from '../../../lib/nextStepToken.js';
import { buildEmail, WORDING } from './wording.mjs';
import { POSTAL_ADDRESS } from '../unsubscribe.mjs';

/** The footer address: NEXT_STEPS_POSTAL_ADDRESS, else the company address every other VibeBuild email uses. */
export const postalAddress = (env = process.env) => String(env.NEXT_STEPS_POSTAL_ADDRESS || '').trim() || POSTAL_ADDRESS;

export const WEB_BASE = 'https://vibebuild.cc';
export const API_BASE_DEFAULT = 'https://vibecoder-api.fly.dev';

const api = (env) => String(env.NEXT_STEPS_API_BASE || API_BASE_DEFAULT).replace(/\/+$/, '');

/** The three links of a notification (all signed): open the app with the ideas showing, stop this app, stop all. */
export function linksFor({ userId, projectId, notificationId, now, env }) {
    const open = signToken({ scope: 'open', userId, projectId, notificationId, now, env });
    const proj = signToken({ scope: 'proj', userId, projectId, now, env });
    const all = signToken({ scope: 'all', userId, now, env });
    return {
        tokens: { open, proj, all },
        openUrl: `${WEB_BASE}/project/${projectId}?utm_source=nextstep&utm_medium=email&chips=1&ns=${open}`,
        stopProjectUrl: `${api(env)}/api/suggestions/stop-project?t=${proj}`,
        stopAllUrl: `${api(env)}/api/suggestions/unsubscribe?t=${all}`,
    };
}

/**
 * @param {object} a
 * @param {object} a.decision  an item with decision 'send' from planRun
 * @param {object} a.contact   { email, fcmToken, apnsToken }, never logged
 * @param {object} a.store
 * @param {{ fcm?: Function, apns?: Function, email?: Function }} a.senders
 * @param {{ record: Function }} [a.events]
 * @returns {Promise<{status: 'sent'|'failed'|'duplicate'|'error', detail?: string}>}
 */
export async function deliverOne({ decision, contact, store, senders, events, now, env = process.env }) {
    const ideaIds = decision.ideas.map((i) => i.id);
    const row = { user_id: decision.userId, project_id: decision.projectId, idea_ids: ideaIds, channel: decision.channel, status: 'pending', dedupe_key: decision.dedupeKey, ignored_streak: decision.ignoredStreak || 0 };
    const ins = await store.insertLog(row);
    if (ins.duplicate) return { status: 'duplicate' };
    if (!ins.id) return { status: 'error', detail: `log write failed (${ins.error})` };

    let outcome = 'failed'; let detail;
    try {
        const links = linksFor({ userId: decision.userId, projectId: decision.projectId, notificationId: ins.id, now, env });
        if (decision.pushKind === 'push_android') {
            // Data only: the app writes the notice in the person's language and offers "stop for this app" and "stop all" from the tokens.
            const r = await senders.fcm(contact.fcmToken, WORDING.pushTitle, WORDING.pushBody(ideaIds.length), { kind: 'next_step_suggest', projectId: decision.projectId, ideas: ideaIds.join(','), t: links.tokens.open, ts: links.tokens.proj, ta: links.tokens.all }, { dataOnly: true });
            outcome = r.outcome === 'sent' ? 'sent' : 'failed'; detail = r.outcome;
            if (r.outcome === 'unregistered') await store.clearFcmToken(decision.userId, contact.fcmToken);
        } else if (decision.pushKind === 'push_ios') {
            await senders.apns(contact.apnsToken, WORDING.pushTitle, WORDING.pushBody(ideaIds.length), { kind: 'next_step_suggest', projectId: decision.projectId, chips: '1', t: links.tokens.open });
            outcome = 'sent'; // the APNs sender does not report a result; a rejected token shows as no opens
        } else {
            const mail = buildEmail({ ideas: decision.ideas, openUrl: links.openUrl, stopProjectUrl: links.stopProjectUrl, stopAllUrl: links.stopAllUrl, postalAddress: postalAddress(env), lang: decision.lang, appName: decision.appName });
            const r = await senders.email({ to: contact.email, subject: mail.subject, text: mail.text, html: mail.html, headers: { 'List-Unsubscribe': `<${links.stopAllUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
            outcome = r.ok ? 'sent' : 'failed'; detail = r.ok ? undefined : `email ${r.status || 'error'}`;
        }
    } catch (e) {
        outcome = 'failed'; detail = e?.code || e?.name || 'error';
    }
    await store.updateLog(ins.id, outcome === 'sent' ? { status: 'sent', sent_at: new Date(now).toISOString() } : { status: 'failed' });
    if (outcome === 'sent') await events?.record('next_step_notification_sent', { userId: decision.userId, props: { channel: decision.channel, count: ideaIds.length } });
    return { status: outcome, detail };
}

/** Sends through Resend with plain fetch (no SDK). Never logs the address or the body. */
export function resendSender({ apiKey, from, fetchImpl = fetch, tags = [{ name: 'product', value: 'vibebuild' }, { name: 'campaign_id', value: 'vibebuild-nextstep' }] }) {
    return async ({ to, subject, text, html, headers }) => {
        try {
            const r = await fetchImpl('https://api.resend.com/emails', {
                method: 'POST',
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ from, to: [to], subject, text, html, headers, tags }),
                signal: AbortSignal.timeout(15000),
            });
            return { ok: r.ok, status: r.status };
        } catch { return { ok: false, status: 0 }; }
    };
}
