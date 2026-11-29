// One-way "return" update emails: the plumbing only. Nothing here runs by itself, and with the defaults nothing happens at all.
//
//   RETURN_MAIL_MODE            off (default, anything else counts as off) | dry_run | send
//   dry_run                     renders the exact html and text for each person who would get an email into files, sends nothing,
//                               claims nothing, writes no event. Needs RETURN_MAIL_SECRET (the links are signed) but no provider key.
//   send                        needs ALL of: RETURN_MAIL_RESEND_API_KEY, RETURN_MAIL_SECRET (32+ characters), an https link base
//                               (RETURN_MAIL_PUBLIC_BASE), a From address on the verified domain send.vibebuild.cc, wording that no
//                               longer carries the [PLACEHOLDER] marker, and RETURN_MAIL_APPROVED_FINGERPRINT equal to the fingerprint
//                               of the wording that will be sent (lib/returnMailTemplate.js). Without a key it does nothing.
//   RETURN_MAIL_MAX_PER_RUN     most emails one run sends (default 25)
//   RETURN_MAIL_CAP_DAYS / _CAP_COUNT   at most CAP_COUNT (default 1) emails per person in CAP_DAYS (default 14), across campaigns;
//                               a campaign is also never sent to the same person twice.
//
// Who is never emailed: anyone whose id is not a real account id (chat-only and anonymous ids), anyone without a valid address,
// Apple private-relay addresses, iOS and chat-channel accounts, and anyone on the suppression list (unsubscribed, bounced,
// complained). If the suppression list or the send log cannot be read, nobody is emailed (fail closed).
//
// Each send is claimed in table return_mail_sends BEFORE the provider is called (unique per person and campaign), so a crash or a
// second run can never send twice; the provider also gets an idempotency key. No address is written to a log, a file or an event.
import { mkdir as fsMkdir, writeFile as fsWriteFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RETURN_CAMPAIGNS } from '../lib/appEvents.js';
import { renderReturnMail, templateFingerprint, templateIsPlaceholder, TEMPLATES } from '../lib/returnMailTemplate.js';
import { MIN_SECRET_LENGTH, signClick, signUnsubscribe, verifyClick } from '../lib/returnMailToken.js';
import { createWindowLimiter } from '../lib/rateWindow.js';

export const PROVIDER_URL = 'https://api.resend.com/emails';
export const SENDER_DOMAIN = 'send.vibebuild.cc';
export const DEFAULT_FROM = `VibeBuild <updates@${SENDER_DOMAIN}>`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>"',;:()[\]\\]+@[^\s@<>"',;:()[\]\\]+\.[^\s@<>"',;:()[\]\\]+$/;
const DAY = 86_400_000;
const ACTIVE_EVENTS = ['app_open', 'login', 'build_started', 'tweak_started', 'publish'];
const BOT_UA = /bot|crawl|spider|preview|scanner|monitor|curl|wget|python|java\/|okhttp|headless|safelinks|proofpoint|mimecast|barracuda|slurp|facebookexternalhit|whatsapp\/|telegram/i;
const MISSING = (e) => e && (e.code === '42P01' || e.code === 'PGRST205');
const intFrom = (raw, fallback) => { const n = Number(raw); return raw !== undefined && raw !== '' && Number.isInteger(n) && n > 0 ? n : fallback; };
const chunks = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };

function maskEmail(email) {
    const [local, domain] = String(email).split('@');
    return `${(local || '')[0] || '*'}***@${domain || ''}`;
}

/** Everything read from the environment, per call (so a changed variable applies without a restart). */
export function readConfig(env = process.env) {
    const mode = env.RETURN_MAIL_MODE === 'dry_run' || env.RETURN_MAIL_MODE === 'send' ? env.RETURN_MAIL_MODE : 'off';
    return {
        mode,
        apiKey: env.RETURN_MAIL_RESEND_API_KEY || '',
        secret: env.RETURN_MAIL_SECRET || '',
        from: env.RETURN_MAIL_FROM || DEFAULT_FROM,
        publicBase: String(env.RETURN_MAIL_PUBLIC_BASE || 'https://vibecoder-api.fly.dev').replace(/\/+$/, ''),
        webBase: String(env.WEB_APP_URL || 'https://vibebuild.cc').replace(/\/+$/, ''),
        approvedFingerprint: env.RETURN_MAIL_APPROVED_FINGERPRINT || '',
        dryRunDir: env.RETURN_MAIL_DRYRUN_DIR || join(tmpdir(), 'vibebuild-return-mail'),
        maxPerRun: intFrom(env.RETURN_MAIL_MAX_PER_RUN, 25),
        capDays: intFrom(env.RETURN_MAIL_CAP_DAYS, 14),
        capCount: intFrom(env.RETURN_MAIL_CAP_COUNT, 1),
    };
}

/** True when this process is set up to serve the unsubscribe, click and webhook routes (a signing secret exists). */
export const routesEnabled = (env = process.env) => typeof env.RETURN_MAIL_SECRET === 'string' && env.RETURN_MAIL_SECRET.length >= MIN_SECRET_LENGTH;

const fromDomainOk = (from) => {
    const m = /<([^<>]+)>\s*$/.exec(from) || [null, from];
    const addr = String(m[1]).trim().toLowerCase();
    return EMAIL.test(addr) && addr.endsWith(`@${SENDER_DOMAIN}`);
};

export function createReturnMail({
    client, env = process.env, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), emit = () => {}, templates = TEMPLATES,
    log = console, writeFile = fsWriteFile, mkdir = fsMkdir,
} = {}) {
    const clickLimit = createWindowLimiter({ windowMs: 10 * 60_000, max: 1, now });

    // ---- who may be emailed -------------------------------------------------------------------------------------------
    function eligibility(c) {
        if (typeof c?.userId !== 'string' || !UUID.test(c.userId)) return 'not_a_real_account';
        if (c.platform === 'ios' || c.platform === 'telegram' || c.platform === 'sms' || c.platform === 'whatsapp') return 'platform';
        const email = typeof c.email === 'string' ? c.email.trim() : '';
        if (!email || email.length > 254 || !EMAIL.test(email)) return 'no_email';
        if (/@privaterelay\.appleid\.com$/i.test(email)) return 'relay_address';
        return null;
    }

    async function guardrails(userId, campaign) {
        const cfg = readConfig(env);
        const sup = await client.from('return_mail_suppressions').select('user_id').eq('user_id', userId).limit(1);
        if (sup.error) return { reason: 'suppression_unreadable' };
        if ((sup.data || []).length) return { reason: 'suppressed' };
        const log_ = await client.from('return_mail_sends').select('id, campaign, status, created_at').eq('user_id', userId);
        if (log_.error) return { reason: 'send_log_unreadable' };
        const rows = log_.data || [];
        const mine = rows.find((r) => r.campaign === campaign && r.status !== 'failed');
        if (mine) return { reason: 'already_sent' };
        const since = now() - cfg.capDays * DAY;
        if (rows.filter((r) => (r.status === 'sent' || r.status === 'pending') && Date.parse(r.created_at) >= since).length >= cfg.capCount) return { reason: 'frequency_cap' };
        return { retry: rows.find((r) => r.campaign === campaign && r.status === 'failed') || null };
    }

    // ---- composing ----------------------------------------------------------------------------------------------------
    function compose(c, campaign, cfg) {
        const open = `${cfg.publicBase}/api/return-mail/c/${signClick(cfg.secret, { userId: c.userId, campaign, dest: c.projectId ? 'project' : 'home', projectId: c.projectId, now: now() })}`;
        const unsubscribe = `${cfg.publicBase}/api/return-mail/unsubscribe?t=${signUnsubscribe(cfg.secret, c.userId)}`;
        const msg = renderReturnMail({ campaign, visits: campaign === 'lapsed_visits' ? c.visits : undefined, links: { open, unsubscribe }, templates });
        return { ...msg, unsubscribe };
    }

    async function writeDryRun(dir, campaign, c, msg) {
        const key = createHash('sha256').update(c.userId).digest('hex').slice(0, 8);
        const base = join(dir, `${campaign}-${key}`);
        await writeFile(`${base}.html`, msg.html);
        await writeFile(`${base}.txt`, msg.text);
        await writeFile(`${base}.json`, JSON.stringify({ campaign, to: maskEmail(c.email), subject: msg.subject, headers: { 'List-Unsubscribe': `<${msg.unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }, null, 2));
    }

    // ---- sending ------------------------------------------------------------------------------------------------------
    async function sendOne(c, campaign, cfg, runDir) {
        const bad = eligibility(c);
        if (bad) return { outcome: 'skipped', reason: bad };
        if (campaign === 'lapsed_visits' && !(c.projectId && Number.isInteger(c.visits) && c.visits > 0)) return { outcome: 'skipped', reason: 'no_visits_to_report' };
        const g = await guardrails(c.userId, campaign);
        if (g.reason) return { outcome: 'skipped', reason: g.reason };
        const msg = compose(c, campaign, cfg);
        if (cfg.mode === 'dry_run') { await writeDryRun(runDir, campaign, c, msg); return { outcome: 'rendered' }; }

        // Claim first: the unique (user, campaign) row means only one run can ever send this email.
        if (g.retry) {
            const upd = await client.from('return_mail_sends').update({ status: 'pending' }).eq('id', g.retry.id).eq('status', 'failed');
            if (upd.error) return { outcome: 'skipped', reason: 'send_log_unreadable' };
        } else {
            const ins = await client.from('return_mail_sends').insert({ user_id: c.userId, campaign, status: 'pending', created_at: new Date(now()).toISOString() });
            if (ins.error) return { outcome: 'skipped', reason: ins.error.code === '23505' ? 'already_sent' : 'send_log_unreadable' };
        }
        const settle = (patch) => client.from('return_mail_sends').update(patch).eq('user_id', c.userId).eq('campaign', campaign);
        let res;
        try {
            res = await fetchImpl(PROVIDER_URL, {
                method: 'POST',
                headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `return-mail-${campaign}-${c.userId}` },
                body: JSON.stringify({
                    from: cfg.from, to: [c.email.trim()], subject: msg.subject, html: msg.html, text: msg.text,
                    headers: { 'List-Unsubscribe': `<${msg.unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
                    tags: [{ name: 'campaign', value: campaign }, { name: 'user_id', value: c.userId }],
                }),
                signal: AbortSignal.timeout(15_000),
            });
        } catch {
            await settle({ status: 'failed' });
            return { outcome: 'failed' };
        }
        if (res.ok) {
            const body = await res.json().catch(() => ({}));
            await settle({ status: 'sent', sent_at: new Date(now()).toISOString(), provider_id: typeof body?.id === 'string' ? body.id.slice(0, 64) : null });
            emit('return_mail_sent', { userId: c.userId, props: { campaign } });
            return { outcome: 'sent' };
        }
        if (res.status === 401 || res.status === 403) { await settle({ status: 'failed' }); return { outcome: 'failed', abort: 'provider_auth' }; }
        if (res.status >= 500 || res.status === 429) { await settle({ status: 'failed' }); return { outcome: 'failed' }; }
        await settle({ status: 'skipped' }); // the provider refused this message or address: final, not retried
        return { outcome: 'skipped', reason: 'provider_refused' };
    }

    /** Who to write to: ready apps made 3 to 30 days ago by people with no activity (and no new app) in the last 3 days. */
    async function findLapsed({ campaign, limit = 100, minDays = 3, maxDays = 30 } = {}) {
        const t = now();
        const since = new Date(t - maxDays * DAY).toISOString();
        const until = new Date(t - minDays * DAY).toISOString();
        const { data: apps, error } = await client.from('projects').select('id, creator_id, created_at, published_url').eq('status', 'ready').gte('created_at', since).lte('created_at', until).order('created_at', { ascending: false }).limit(2000);
        if (error) return [];
        const byCreator = new Map();
        for (const p of apps || []) { if (!byCreator.has(p.creator_id)) byCreator.set(p.creator_id, []); byCreator.get(p.creator_id).push(p); }
        let ids = [...byCreator.keys()].filter((id) => typeof id === 'string' && UUID.test(id));
        const drop = new Set();
        for (const part of chunks(ids, 100)) {
            const act = await client.from('app_events').select('user_id').in('user_id', part).in('event', ACTIVE_EVENTS).gte('created_at', until);
            if (act.error) return []; // unknown activity: write to nobody
            for (const r of act.data || []) drop.add(r.user_id);
            const fresh = await client.from('projects').select('creator_id').in('creator_id', part).gte('created_at', until);
            if (fresh.error) return [];
            for (const r of fresh.data || []) drop.add(r.creator_id);
        }
        ids = ids.filter((id) => !drop.has(id));
        const users = new Map();
        for (const part of chunks(ids, 100)) {
            const u = await client.from('users').select('user_id, email, platform').in('user_id', part);
            if (u.error) return [];
            for (const r of u.data || []) users.set(r.user_id, r);
        }
        const out = [];
        for (const id of ids) {
            const u = users.get(id);
            if (!u) continue;
            const mine = byCreator.get(id);
            let pick = mine.find((p) => p.published_url) || mine[0];
            let visits = null;
            if (campaign === 'lapsed_visits') {
                const v = await client.rpc('vibebuild_creator_visits', { p_user: id });
                const rows = v.error ? [] : (v.data || []);
                const best = rows.filter((r) => mine.some((p) => p.id === r.project_id)).sort((a, b) => Number(b.total) - Number(a.total))[0];
                if (best) { pick = mine.find((p) => p.id === best.project_id); visits = Number(best.total) || 0; }
            }
            out.push({ userId: id, email: u.email, platform: u.platform, projectId: pick.id, visits });
            if (out.length >= limit) break;
        }
        return out;
    }

    /** One run. Returns counts only (never an address). `candidates` may be passed in; otherwise findLapsed() chooses them. */
    async function run({ campaign, candidates, limit } = {}) {
        const cfg = readConfig(env);
        if (cfg.mode === 'off') return { mode: 'off' };
        if (!RETURN_CAMPAIGNS.includes(campaign)) return { mode: cfg.mode, refused: 'bad_campaign' };
        if (cfg.secret.length < MIN_SECRET_LENGTH) return { mode: cfg.mode, refused: 'no_secret' };
        const fingerprint = templateFingerprint(templates);
        if (cfg.mode === 'send') {
            if (!cfg.apiKey) return { mode: 'send', refused: 'no_key' };
            if (templateIsPlaceholder(templates)) return { mode: 'send', refused: 'placeholder_wording' };
            if (cfg.approvedFingerprint !== fingerprint) return { mode: 'send', refused: 'wording_not_approved' };
            if (!cfg.publicBase.startsWith('https://') || !cfg.webBase.startsWith('https://') || !fromDomainOk(cfg.from)) return { mode: 'send', refused: 'bad_config' };
        }
        const list = candidates || await findLapsed({ campaign, limit: limit || cfg.maxPerRun * 4 });
        const result = { mode: cfg.mode, campaign, considered: 0, sent: 0, rendered: 0, failed: 0, skipped: {}, fingerprint };
        let runDir = null;
        if (cfg.mode === 'dry_run') { runDir = join(cfg.dryRunDir, new Date(now()).toISOString().replace(/[:.]/g, '-')); await mkdir(runDir, { recursive: true }); result.dir = runDir; }
        for (const c of list) {
            if (result.sent >= cfg.maxPerRun) break;
            result.considered++;
            let r;
            try { r = await sendOne(c, campaign, cfg, runDir); } catch { r = { outcome: 'failed' }; }
            if (r.outcome === 'sent') result.sent++;
            else if (r.outcome === 'rendered') result.rendered++;
            else if (r.outcome === 'failed') result.failed++;
            else result.skipped[r.reason] = (result.skipped[r.reason] || 0) + 1;
            if (r.abort) { result.refused = r.abort; break; }
        }
        log.log?.(`[return-mail] ${cfg.mode} ${campaign}: considered=${result.considered} sent=${result.sent} rendered=${result.rendered} failed=${result.failed}`);
        return result;
    }

    // ---- what happens after a send --------------------------------------------------------------------------------------
    async function suppress(userId, reason) {
        if (typeof userId !== 'string' || !UUID.test(userId)) return { ok: false };
        const existing = await client.from('return_mail_suppressions').select('user_id').eq('user_id', userId).limit(1);
        if (existing.error) return { ok: false };
        if ((existing.data || []).length) return { ok: true, already: true };
        const ins = await client.from('return_mail_suppressions').upsert({ user_id: userId, reason, created_at: new Date(now()).toISOString() }, { onConflict: 'user_id', ignoreDuplicates: true });
        return ins.error ? { ok: false } : { ok: true };
    }

    async function unsubscribe(userId) {
        const r = await suppress(userId, 'unsubscribed');
        if (r.ok && !r.already) emit('return_mail_unsubscribed', { userId, props: { mail_reason: 'unsubscribed' } });
        return { ok: r.ok };
    }

    /** A webhook payload from the mail provider. Permanent bounces and complaints suppress the person; everything else is ignored. */
    async function handleProviderEvent(evt) {
        try {
            const type = evt?.type;
            const data = evt?.data || {};
            let reason = null;
            if (type === 'email.complained') reason = 'complained';
            else if (type === 'email.bounced' && String(data?.bounce?.type || '').toLowerCase() === 'permanent') reason = 'bounced';
            if (!reason) return { handled: false };
            const tags = Array.isArray(data.tags) ? Object.fromEntries(data.tags.filter((x) => x && typeof x.name === 'string').map((x) => [x.name, x.value])) : (data.tags || {});
            let userId = typeof tags.user_id === 'string' && UUID.test(tags.user_id) ? tags.user_id.toLowerCase() : null;
            if (!userId) {
                const to = Array.isArray(data.to) ? data.to[0] : data.to;
                if (typeof to === 'string' && EMAIL.test(to)) {
                    const u = await client.from('users').select('user_id').eq('email', to).limit(1);
                    userId = !u.error && u.data?.[0]?.user_id && UUID.test(u.data[0].user_id) ? u.data[0].user_id : null;
                }
            }
            if (!userId) return { handled: false };
            const r = await suppress(userId, reason);
            if (!r.ok) return { handled: false };
            if (!r.already) emit('return_mail_suppressed', { userId, props: { mail_reason: reason } });
            return { handled: true, reason };
        } catch { return { handled: false }; }
    }

    /** A click on a tracked link: where to send the person, and a passive event when it looks like a person (not a link scanner), once per 10 minutes. */
    function click(token, { userAgent = '' } = {}) {
        const cfg = readConfig(env);
        const v = verifyClick(cfg.secret, token, now());
        if (!v.ok) return { ok: false };
        const location = v.dest === 'project' ? `${cfg.webBase}/project/${v.projectId}?vb_via=${v.campaign}` : `${cfg.webBase}/dashboard?vb_via=${v.campaign}`;
        try {
            if (userAgent && !BOT_UA.test(userAgent) && clickLimit.hit(createHash('sha256').update(String(token)).digest('base64'))) {
                emit('tracked_link_clicked', { userId: v.userId, props: { campaign: v.campaign, channel: 'email' } });
            }
        } catch { /* a click is never lost to an event failure */ }
        return { ok: true, location };
    }

    /** Account deletion: the person's rows in both tables. A missing table (migration not applied) is not an error. */
    async function deleteForUser(userId) {
        try {
            if (typeof userId !== 'string' || !UUID.test(userId)) return false;
            let ok = true;
            for (const table of ['return_mail_sends', 'return_mail_suppressions']) {
                const { error } = await client.from(table).delete().eq('user_id', userId);
                if (error && !MISSING(error)) ok = false;
            }
            return ok;
        } catch { return false; }
    }

    return { run, findLapsed, handleProviderEvent, unsubscribe, click, deleteForUser, fingerprint: () => templateFingerprint(templates) };
}
