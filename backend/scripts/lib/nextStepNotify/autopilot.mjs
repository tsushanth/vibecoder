// Third message type of the notification job: "Autopilot has one idea for <app>" (docs/AUTOPILOT.md, lib/autopilot.js).
// One notice per proposal (dedupe key ap1:<proposal id>), at most one Autopilot notice per person per day, account switch respected
// (users.suggestion_notifications_enabled). The creator switched Autopilot on for that app, so the app switch for next-step ideas does
// not apply. Nothing changes in the app until the creator approves on the card.
//
// Words: the push title is the app's own name and the body is the proposal's one-sentence reason, both already in the creator's
// language (the proposal is written in the language they had when they switched Autopilot on). The email has 5 short lines of its own,
// translated below for the web app's 12 languages (English for any other). Android: a plain notification (kind 'other' opens the
// project in every app version), so no app update is needed for the notice itself.
//
// Gates (on top of the job's shared ones: stop files, token secret, suppression list while email is on):
//   AUTOPILOT_ENABLED not off; AUTOPILOT_WORDING_OK equals autopilotWordingHash() (the owner's approval of the email lines) — EXCEPT for
//   accounts on AUTOPILOT_ALLOWLIST, which get it before that approval (the owner's own accounts during the allowlist stage);
//   migration 20261218000000 applied (log kind 'autopilot').
import { createHash } from 'node:crypto';
import { signToken } from '../../../lib/nextStepToken.js';
import { POSTAL_ADDRESS } from '../unsubscribe.mjs';
import { channelFor, emailUsable, HOUR } from './policy.mjs';
import { autopilotConfig } from '../../../lib/autopilot.js';

export const KIND = 'autopilot';
export const AUTOPILOT_POLICY = Object.freeze({ perDayPerPerson: 1, dailyCap: 60, perRunLimit: 30, maxAgeHours: 72 });
export const AUTOPILOT_SKIP = Object.freeze({
    account_off: 'account switch is off', no_contact: 'no usable push or email address', suppressed: 'email address is on the suppression list',
    today: 'an Autopilot notice was sent to this person in the last 20 hours', not_approved: 'the email wording is not approved yet and the person is not on the allowlist',
    run_limit: 'this run is at its limit', daily_cap: 'the daily cap is reached',
});

// Email lines per language. {app} is replaced by the app's name.
export const EMAIL_WORDING = Object.freeze({
    en: { intro: 'Autopilot has one idea for {app}:', why: 'Why:', button: 'Review the idea', note: 'Nothing changes until you approve it. You can undo it with one tap.', footer: 'You get this because you switched on Autopilot for this app.', stop: 'Stop these emails' },
    es: { intro: 'Autopilot tiene una idea para {app}:', why: 'Por qué:', button: 'Ver la idea', note: 'No cambia nada hasta que la apruebes. Puedes deshacerla con un toque.', footer: 'Recibes esto porque activaste Autopilot para esta app.', stop: 'No enviar más estos correos' },
    fr: { intro: 'Autopilot a une idée pour {app} :', why: 'Pourquoi :', button: 'Voir l\'idée', note: 'Rien ne change tant que vous ne l\'approuvez pas. Vous pouvez l\'annuler en un geste.', footer: 'Vous recevez ceci car vous avez activé Autopilot pour cette app.', stop: 'Ne plus recevoir ces e-mails' },
    de: { intro: 'Autopilot hat eine Idee für {app}:', why: 'Warum:', button: 'Idee ansehen', note: 'Nichts ändert sich, bis du zustimmst. Du kannst es mit einem Tipp rückgängig machen.', footer: 'Du erhältst das, weil du Autopilot für diese App eingeschaltet hast.', stop: 'Diese E-Mails abbestellen' },
    ja: { intro: 'Autopilot から {app} への提案が1つあります:', why: '理由:', button: '提案を見る', note: 'あなたが承認するまで何も変わりません。ワンタップで元に戻せます。', footer: 'このアプリで Autopilot をオンにしたため、このメールが届いています。', stop: 'このメールを停止' },
    zh: { intro: 'Autopilot 为 {app} 提出了一个建议：', why: '原因：', button: '查看建议', note: '在你批准之前不会有任何改动。轻点一下即可撤销。', footer: '你收到这封邮件，是因为你为这个应用开启了 Autopilot。', stop: '停止接收这些邮件' },
    'zh-TW': { intro: 'Autopilot 為 {app} 提出了一個建議：', why: '原因：', button: '查看建議', note: '在你核准之前不會有任何變更。輕點一下即可復原。', footer: '你收到這封郵件，是因為你為這個應用程式開啟了 Autopilot。', stop: '停止接收這些郵件' },
    'zh-HK': { intro: 'Autopilot 為 {app} 提出了一個建議：', why: '原因：', button: '查看建議', note: '在你批准之前不會有任何更改。輕按一下即可還原。', footer: '你收到這封電郵，是因為你為這個應用程式開啟了 Autopilot。', stop: '停止接收這些電郵' },
    ko: { intro: 'Autopilot이 {app}에 대한 아이디어를 하나 제안합니다:', why: '이유:', button: '아이디어 보기', note: '승인하기 전에는 아무것도 바뀌지 않습니다. 한 번의 탭으로 되돌릴 수 있습니다.', footer: '이 앱에서 Autopilot을 켜셨기 때문에 이 메일을 받으셨습니다.', stop: '이 메일 그만 받기' },
    pt: { intro: 'O Autopilot tem uma ideia para {app}:', why: 'Por quê:', button: 'Ver a ideia', note: 'Nada muda até você aprovar. Você pode desfazer com um toque.', footer: 'Você recebe isto porque ativou o Autopilot para este app.', stop: 'Parar estes e-mails' },
    it: { intro: 'Autopilot ha un\'idea per {app}:', why: 'Perché:', button: 'Vedi l\'idea', note: 'Non cambia nulla finché non approvi. Puoi annullare con un tocco.', footer: 'Ricevi questa email perché hai attivato Autopilot per questa app.', stop: 'Non ricevere più queste email' },
    hi: { intro: 'Autopilot के पास {app} के लिए एक सुझाव है:', why: 'क्यों:', button: 'सुझाव देखें', note: 'जब तक आप मंज़ूरी नहीं देते, कुछ नहीं बदलेगा। एक टैप में वापस ले सकते हैं।', footer: 'आपको यह इसलिए मिला क्योंकि आपने इस ऐप के लिए Autopilot चालू किया है।', stop: 'ये ईमेल बंद करें' },
});
export function emailWords(lang) {
    const l = String(lang || '');
    return EMAIL_WORDING[l] || EMAIL_WORDING[l.split('-')[0]] || EMAIL_WORDING.en;
}

/** Fingerprint of every email line in every language (for AUTOPILOT_WORDING_OK). */
export function autopilotWordingHash() {
    const parts = Object.entries(EMAIL_WORDING).map(([l, w]) => `${l}:${Object.entries(w).map(([k, v]) => `${k}=${v}`).join('|')}`);
    return createHash('sha256').update(`autopilot\n${parts.join('\n')}`).digest('hex').slice(0, 16);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const appName = (t) => {
    const s = String(t || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/https?:\/\/\S+|www\.\S+/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return 'Your app';
    return [...s].length > 40 ? `${[...s].slice(0, 39).join('').trim()}…` : s;
};

export function buildAutopilotEmail({ app, change, reason, lang, openUrl, stopAllUrl, postalAddress }) {
    const w = emailWords(lang); const intro = w.intro.replace('{app}', app);
    const text = [intro, '', change, '', `${w.why} ${reason}`, '', w.note, '', `${w.button}: ${openUrl}`, '', '--', w.footer, `${w.stop}: ${stopAllUrl}`, postalAddress, ''].join('\n');
    const html = `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827">`
        + `<p style="margin:0 0 8px">${esc(intro)}</p><p style="margin:0 0 12px;font-weight:600">${esc(change)}</p>`
        + `<p style="margin:0 0 12px;color:#4b5563">${esc(w.why)} ${esc(reason)}</p><p style="margin:0 0 20px;color:#4b5563">${esc(w.note)}</p>`
        + `<a href="${esc(openUrl)}" style="display:inline-block;background:#6366f1;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600">${esc(w.button)}</a>`
        + `<p style="margin-top:28px;font-size:12px;line-height:1.5;color:#6b7280">${esc(w.footer)}<br><a href="${esc(stopAllUrl)}">${esc(w.stop)}</a><br>${esc(postalAddress)}</p></div>`;
    return { subject: `${app}: ${[...String(change)].length > 70 ? `${[...String(change)].slice(0, 69).join('').trim()}…` : change}`, text, html };
}

const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

/**
 * Who gets an Autopilot notice now: proposals still open, not yet notified, made in the last 72 hours.
 * Store: autopilotPending({ sinceIso }) -> [{ id, project_id, user_id, change_text, reason, lang, title }], users, pushReg, log.
 */
export async function planAutopilot({ store, now, env = process.env, policy = AUTOPILOT_POLICY, isSuppressed = () => false, wordingApproved = false, emailEnabled = true, alreadyToday = 0 }) {
    const reasons = {}; const channels = { push_android: 0, email: 0 }; const decisions = [];
    if (typeof store.autopilotPending !== 'function') return { decisions, users: reasons, channels };
    const rows = await store.autopilotPending({ sinceIso: new Date(now - policy.maxAgeHours * HOUR).toISOString() });
    const ids = [...new Set(rows.map((r) => r.user_id))];
    if (!ids.length) return { decisions, users: reasons, channels };
    const allow = autopilotConfig(env).allowlist;
    const [users, regs, log] = await Promise.all([store.users(ids), store.pushReg(ids), store.log(ids, new Date(now - 24 * HOUR).toISOString())]);
    const servedToday = new Set(log.filter((r) => r.kind === KIND && ['sent', 'pending'].includes(r.status) && now - Date.parse(r.created_at) < 20 * HOUR).map((r) => r.user_id));
    let budget = Math.max(0, Math.min(policy.perRunLimit, policy.dailyCap - alreadyToday));
    for (const p of rows) {
        const skip = (reason) => { bump(reasons, reason); decisions.push({ kind: KIND, userId: p.user_id, projectId: p.project_id, proposalId: p.id, decision: 'skip', reason }); };
        if (!wordingApproved && !allow.has(String(p.user_id).toLowerCase())) { skip('not_approved'); continue; }
        const u = users.get(p.user_id);
        if (!u) { skip('no_contact'); continue; }
        if (u.suggestion_notifications_enabled === false) { skip('account_off'); continue; }
        if (servedToday.has(p.user_id)) { skip('today'); continue; }
        const channel = channelFor({ user: u, hasApns: false, reg: regs.get(p.user_id), pushMinVersion: '0.0.1', emailEnabled });
        if (!channel || channel === 'email_off') { skip('no_contact'); continue; }
        if (channel === 'email' && (!emailUsable(u.email) || isSuppressed(u.email))) { skip('suppressed'); continue; }
        if (budget <= 0) { skip(alreadyToday >= policy.dailyCap ? 'daily_cap' : 'run_limit'); continue; }
        budget--; bump(channels, channel); servedToday.add(p.user_id);
        decisions.push({ kind: KIND, userId: p.user_id, projectId: p.project_id, proposalId: p.id, decision: 'send', channel: channel === 'email' ? 'email' : 'push', pushKind: channel,
            app: appName(p.title), change: p.change_text, why: p.reason, lang: p.lang, dedupeKey: `ap1:${p.id}` });
    }
    return { decisions, users: reasons, channels };
}

/** Sends one planned notice: log row first (unique key per proposal), then the send, then the proposal is marked notified. */
export async function deliverAutopilot({ decision, contact, store, senders, events, now, env = process.env, webBase = 'https://vibebuild.cc', apiBase }) {
    const ins = await store.insertLog({ kind: KIND, user_id: decision.userId, project_id: decision.projectId, idea_ids: [], channel: decision.channel, status: 'pending', dedupe_key: decision.dedupeKey, ignored_streak: 0 });
    if (ins.duplicate) return { status: 'duplicate' };
    if (!ins.id) return { status: 'error', detail: `log write failed (${ins.error})` };
    let outcome = 'failed'; let detail;
    try {
        const open = signToken({ scope: 'open', userId: decision.userId, projectId: decision.projectId, notificationId: ins.id, now, env });
        const all = signToken({ scope: 'all', userId: decision.userId, now, env });
        const api = String(apiBase || env.NEXT_STEPS_API_BASE || 'https://vibecoder-api.fly.dev').replace(/\/+$/, '');
        const openUrl = `${webBase}/project/${decision.projectId}?utm_source=autopilot&utm_medium=email&autopilot=1&ns=${open}`;
        const stopAllUrl = `${api}/api/suggestions/unsubscribe?t=${all}`;
        if (decision.pushKind === 'push_android') {
            const r = await senders.fcm(contact.fcmToken, decision.app, decision.why, { kind: 'other', projectId: decision.projectId, autopilot: '1' });
            outcome = r.outcome === 'sent' ? 'sent' : 'failed'; detail = r.outcome;
            if (r.outcome === 'unregistered') await store.clearFcmToken(decision.userId, contact.fcmToken);
        } else {
            const mail = buildAutopilotEmail({ app: decision.app, change: decision.change, reason: decision.why, lang: decision.lang, openUrl, stopAllUrl, postalAddress: String(env.NEXT_STEPS_POSTAL_ADDRESS || '').trim() || POSTAL_ADDRESS });
            const r = await senders.email({ to: contact.email, subject: mail.subject, text: mail.text, html: mail.html, headers: { 'List-Unsubscribe': `<${stopAllUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
            outcome = r.ok ? 'sent' : 'failed'; detail = r.ok ? undefined : `email ${r.status || 'error'}`;
        }
    } catch (e) { outcome = 'failed'; detail = e?.code || e?.name || 'error'; }
    await store.updateLog(ins.id, outcome === 'sent' ? { status: 'sent', sent_at: new Date(now).toISOString() } : { status: 'failed' });
    if (outcome === 'sent') { await store.markAutopilotNotified?.(decision.proposalId, new Date(now).toISOString()); await events?.record('autopilot_notification_sent', { userId: decision.userId, props: { channel: decision.channel } }); }
    return { status: outcome, detail };
}

/** Closed gates for Autopilot notices (the shared ones are checked by the caller). */
export function autopilotGates({ env, schema }) {
    const g = [];
    if (autopilotConfig(env).mode === 'off') g.push('AUTOPILOT_ENABLED is off');
    if (schema && !schema.kindColumn) g.push('the notification kind column is missing (migration 20261217000000)');
    return g;
}
