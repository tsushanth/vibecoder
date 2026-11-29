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
// Each send is claimed BEFORE the provider is called, in ONE database call (function vibebuild_claim_return_mail) that checks the
// suppression list, the per-campaign key and the frequency cap under a per-person lock: two runs, or two campaigns at once, cannot both
// send, and only one run can take a failed email back. The message of a retry is exactly the first one (project, visit count and link
// expiry are fixed at the claim), and the provider also gets an idempotency key. A person's address must be CONFIRMED in the auth
// system. Suppression is also kept by a hash of the address and survives account deletion. No address is written to a log, a file or an
// event, and dry-run files carry placeholder links, not live ones.
import { mkdir as fsMkdir, writeFile as fsWriteFile } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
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

// First letter of the name, and the domain only for the big consumer providers (a company domain can name an employer).
function maskEmail(email) {
    const [local, domain] = String(email).split('@');
    return `${(local || '')[0] || '*'}***@${CONSUMER.has(String(domain).toLowerCase()) ? domain : '***'}`;
}

/** Everything read from the environment, per call (so a changed variable applies without a restart). */
export function readConfig(env = process.env) {
    const mode = env.RETURN_MAIL_MODE === 'dry_run' || env.RETURN_MAIL_MODE === 'send' ? env.RETURN_MAIL_MODE : 'off';
    return {
        mode,
        apiKey: env.RETURN_MAIL_RESEND_API_KEY || '',
        secret: env.RETURN_MAIL_SECRET || '',
        from: env.RETURN_MAIL_FROM || DEFAULT_FROM,
        // No default: links must be on a vibebuild.cc host that reaches this API (send mode refuses anything else).
        publicBase: String(env.RETURN_MAIL_PUBLIC_BASE || '').replace(/\/+$/, ''),
        // Where tracked links land. Anything that is not https on a vibebuild.cc host is not used for a redirect (the default is), and send mode refuses it.
        webValid: webBaseOk(String(env.WEB_APP_URL || 'https://vibebuild.cc').replace(/\/+$/, '')),
        webBase: webBaseOk(String(env.WEB_APP_URL || 'https://vibebuild.cc').replace(/\/+$/, '')) ? String(env.WEB_APP_URL || 'https://vibebuild.cc').replace(/\/+$/, '') : 'https://vibebuild.cc',
        // The address hash key: dedicated (not the link-signing secret), with an id stored on each row so it can be rotated.
        hashKey: String(env.RETURN_MAIL_HASH_KEY || ''),
        hashKeyId: String(env.RETURN_MAIL_HASH_KEY_ID || 'k1'),
        hashKeyPrevious: String(env.RETURN_MAIL_HASH_KEY_PREVIOUS || ''),
        hashKeyPreviousId: String(env.RETURN_MAIL_HASH_KEY_PREVIOUS_ID || ''),
        confirmTimeoutMs: intFrom(env.RETURN_MAIL_CONFIRM_TIMEOUT_MS, 3000),
        approvedFingerprint: env.RETURN_MAIL_APPROVED_FINGERPRINT || '',
        dryRunDir: env.RETURN_MAIL_DRYRUN_DIR || join(tmpdir(), 'vibebuild-return-mail'),
        maxPerRun: intFrom(env.RETURN_MAIL_MAX_PER_RUN, 25),
        capDays: intFrom(env.RETURN_MAIL_CAP_DAYS, 14),
        capCount: intFrom(env.RETURN_MAIL_CAP_COUNT, 1),
    };
}

/** True when this process is set up to serve the unsubscribe, click and webhook routes (a signing secret exists). */
export const routesEnabled = (env = process.env) => typeof env.RETURN_MAIL_SECRET === 'string' && env.RETURN_MAIL_SECRET.length >= MIN_SECRET_LENGTH;

const publicBaseOk = (base) => {
    try { const u = new URL(base); return u.protocol === 'https:' && !u.username && !u.password && (u.hostname === 'vibebuild.cc' || u.hostname.endsWith('.vibebuild.cc')); } catch { return false; }
};
const webBaseOk = publicBaseOk;

const KEY_ID = /^[A-Za-z0-9_-]{1,16}$/;
const MIN_HASH_KEY = 32;
/** The keys offered for address hashes: the current one first, then the previous one (during a rotation). Empty without a usable key. */
export function hashKeys(cfg) {
    const keys = [];
    if (cfg.hashKey.length >= MIN_HASH_KEY && KEY_ID.test(cfg.hashKeyId)) keys.push({ id: cfg.hashKeyId, key: cfg.hashKey });
    if (keys.length && cfg.hashKeyPrevious.length >= MIN_HASH_KEY && KEY_ID.test(cfg.hashKeyPreviousId) && cfg.hashKeyPreviousId !== cfg.hashKeyId) keys.push({ id: cfg.hashKeyPreviousId, key: cfg.hashKeyPrevious });
    return keys;
}
/** HMAC-SHA256 of the lowercased address under one key (the address itself is never stored). */
export const addressHash = (key, email) => createHmac('sha256', key).update(`vb-return-mail-address:v1:${String(email).trim().toLowerCase()}`).digest('hex');
const withTimeout = (promise, ms) => { let t; return Promise.race([Promise.resolve(promise), new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); t.unref?.(); })]).finally(() => clearTimeout(t)); };
const CONSUMER = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com']);

const fromDomainOk = (from) => {
    if (/[\u0000-\u001f\u007f]/.test(from)) return false; // no control characters (a display name with a line break)
    const m = /<([^<>]+)>\s*$/.exec(from) || [null, from];
    const addr = String(m[1]).trim().toLowerCase();
    return EMAIL.test(addr) && addr.endsWith(`@${SENDER_DOMAIN}`);
};

export function createReturnMail({
    client, env = process.env, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), emit = () => {}, templates = TEMPLATES,
    log = console, writeFile = (p, c) => fsWriteFile(p, c, { mode: 0o600 }), mkdir = (p, o) => fsMkdir(p, { mode: 0o700, ...o }),
    confirmEmail = null,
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

    /** The address must be confirmed in the auth system and be the one on file. Anything unclear is a no. */
    async function checkConfirmed(c) {
        try {
            if (confirmEmail) return await confirmEmail(c);
            // A hung auth service must not stall the run: a timeout is a no.
            const r = await withTimeout(client.auth?.admin?.getUserById?.(c.userId), readConfig(env).confirmTimeoutMs);
            const u = r?.data?.user;
            if (!r || r.error || !u) return { ok: false, reason: 'confirm_unreadable' };
            if (!u.email_confirmed_at && !u.confirmed_at) return { ok: false, reason: 'email_unconfirmed' };
            if (String(u.email || '').trim().toLowerCase() !== c.email.trim().toLowerCase()) return { ok: false, reason: 'email_mismatch' };
            return { ok: true };
        } catch { return { ok: false, reason: 'confirm_unreadable' }; }
    }

    const hashesFor = (cfg, email) => hashKeys(cfg).map((k) => addressHash(k.key, email));

    /** Read-only checks (the real decision is the atomic claim in send mode); also what a dry run reports. Fails closed. */
    async function guardrails(c, campaign) {
        const cfg = readConfig(env);
        const byUser = await client.from('return_mail_suppressions').select('id').eq('user_id', c.userId).limit(1);
        if (byUser.error) return 'suppression_unreadable';
        if ((byUser.data || []).length) return 'suppressed';
        const byHash = await client.from('return_mail_suppressions').select('id').in('email_hash', hashesFor(cfg, c.email)).limit(1);
        if (byHash.error) return 'suppression_unreadable';
        if ((byHash.data || []).length) return 'suppressed';
        const sent = await client.from('return_mail_sends').select('id, campaign, status, created_at').eq('user_id', c.userId);
        if (sent.error) return 'send_log_unreadable';
        const rows = sent.data || [];
        if (rows.some((r) => r.campaign === campaign && r.status !== 'failed')) return 'already_sent';
        const since = now() - cfg.capDays * DAY;
        if (rows.filter((r) => ['sent', 'pending', 'unknown'].includes(r.status) && Date.parse(r.created_at) >= since).length >= cfg.capCount) return 'frequency_cap';
        return null;
    }

    // ---- composing ----------------------------------------------------------------------------------------------------
    /** claim = null in a dry run (placeholder links, nothing live); otherwise the fixed values of the claimed row. */
    function compose(c, campaign, cfg, claim) {
        const base = cfg.publicBase || 'https://links.example.invalid';
        const projectId = claim ? claim.projectId : c.projectId;
        const visits = claim ? claim.visits : c.visits;
        const open = claim
            ? `${base}/api/return-mail/c/${signClick(cfg.secret, { userId: c.userId, campaign, dest: projectId ? 'project' : 'home', projectId, now: claim.claimedAt })}`
            : `${base}/api/return-mail/c/DRYRUN-PLACEHOLDER-TOKEN`;
        const unsubscribe = claim
            ? `${base}/api/return-mail/unsubscribe?t=${signUnsubscribe(cfg.secret, c.userId)}`
            : `${base}/api/return-mail/unsubscribe?t=DRYRUN-PLACEHOLDER-TOKEN`;
        const msg = renderReturnMail({ campaign, visits: campaign === 'lapsed_visits' ? visits : undefined, links: { open, unsubscribe }, templates });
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
        const g = await guardrails(c, campaign);
        if (g) return { outcome: 'skipped', reason: g };
        const ok = await checkConfirmed(c);
        if (!ok.ok) return { outcome: 'skipped', reason: ok.reason };
        if (cfg.mode === 'dry_run') { await writeDryRun(runDir, campaign, c, compose(c, campaign, cfg, null)); return { outcome: 'rendered' }; }

        // The atomic claim: suppression, the per-campaign key and the frequency cap are decided in one database call under a lock.
        const claimRes = await client.rpc('vibebuild_claim_return_mail', {
            p_user: c.userId, p_campaign: campaign, p_email_hashes: hashesFor(cfg, c.email), p_project: c.projectId || null,
            p_visits: Number.isInteger(c.visits) ? c.visits : null, p_cap_days: cfg.capDays, p_cap_count: cfg.capCount,
        });
        const row = Array.isArray(claimRes?.data) ? claimRes.data[0] : claimRes?.data;
        if (claimRes?.error || !row || typeof row.result !== 'string') return { outcome: 'skipped', reason: 'send_log_unreadable' };
        if (row.result !== 'claimed') return { outcome: 'skipped', reason: row.result };
        const claim = { claimedAt: Date.parse(row.claimed_at), projectId: row.project_id || undefined, visits: Number.isInteger(row.visits) ? row.visits : undefined };
        if (!Number.isFinite(claim.claimedAt)) return { outcome: 'skipped', reason: 'send_log_unreadable' };
        if (campaign === 'lapsed_visits' && !(claim.projectId && claim.visits > 0)) { await settle(c, campaign, { status: 'skipped' }); return { outcome: 'skipped', reason: 'no_visits_to_report' }; }

        let msg;
        try { msg = compose(c, campaign, cfg, claim); } catch { await settle(c, campaign, { status: 'skipped' }); return { outcome: 'skipped', reason: 'render_refused' }; }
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
            await settle(c, campaign, { status: 'failed' });
            return { outcome: 'failed' };
        }
        if (res.ok) {
            const body = await res.json().catch(() => ({}));
            await settle(c, campaign, { status: 'sent', sent_at: new Date(now()).toISOString(), provider_id: typeof body?.id === 'string' ? body.id.slice(0, 64) : null });
            emit('return_mail_sent', { userId: c.userId, props: { campaign } });
            return { outcome: 'sent' };
        }
        if (res.status === 401 || res.status === 403) { await settle(c, campaign, { status: 'failed' }); return { outcome: 'failed', abort: 'provider_auth' }; }
        // 409: the provider already has this idempotency key (still processing, or accepted earlier). The message is identical by
        // construction, so the answer is "do not send again": the row stays pending, which no later run takes back.
        if (res.status === 409) return { outcome: 'skipped', reason: 'provider_conflict' };
        if (res.status >= 500 || res.status === 429) { await settle(c, campaign, { status: 'failed' }); return { outcome: 'failed' }; }
        await settle(c, campaign, { status: 'skipped' }); // the provider refused this message or address: final, not retried
        return { outcome: 'skipped', reason: 'provider_refused' };
    }

    // Only the run that holds the claim (status pending) changes the row.
    const settle = (c, campaign, patch) => client.from('return_mail_sends').update(patch).eq('user_id', c.userId).eq('campaign', campaign).eq('status', 'pending');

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
        if (!hashKeys(cfg).length) return { mode: cfg.mode, refused: 'no_hash_key' };
        const fingerprint = templateFingerprint(templates);
        if (cfg.mode === 'send') {
            if (!cfg.apiKey) return { mode: 'send', refused: 'no_key' };
            if (templateIsPlaceholder(templates)) return { mode: 'send', refused: 'placeholder_wording' };
            if (cfg.approvedFingerprint !== fingerprint) return { mode: 'send', refused: 'wording_not_approved' };
            if (!publicBaseOk(cfg.publicBase) || !cfg.webValid || !fromDomainOk(cfg.from)) return { mode: 'send', refused: 'bad_config' };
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
    /**
     * Suppresses a person and/or an address (stored as a keyed hash under the current key, with the key id). Returns { ok, already }.
     * Safe to repeat. A row that has only the person gains the address hash when a later call knows the address.
     */
    async function suppress({ userId, email, reason }) {
        const cfg = readConfig(env);
        const id = typeof userId === 'string' && UUID.test(userId) ? userId.toLowerCase() : null;
        const valid = typeof email === 'string' && EMAIL.test(email.trim());
        const current = hashKeys(cfg)[0];
        const hash = valid && current ? addressHash(current.key, email) : null;
        const lookups = [['user_id', id ? [id] : null], ['email_hash', valid ? hashesFor(cfg, email) : null]];
        if (!id && !valid) return { ok: false };
        if (!id && !hash && valid) return { ok: false }; // an address with no key to hash it under cannot be recorded
        for (const [col, vals] of lookups) {
            if (!vals || !vals.length) continue;
            const found = await client.from('return_mail_suppressions').select('id, email_hash').in(col, vals).limit(1);
            if (found.error) return { ok: false };
            const row = (found.data || [])[0];
            if (row) {
                if (!row.email_hash && hash) await client.from('return_mail_suppressions').update({ email_hash: hash, hash_key_id: current.id }).eq('id', row.id);
                return { ok: true, already: true };
            }
        }
        const ins = await client.from('return_mail_suppressions').insert({ user_id: id, email_hash: hash, hash_key_id: hash ? current.id : null, reason, created_at: new Date(now()).toISOString() });
        if (ins.error) return ins.error.code === '23505' ? { ok: true, already: true } : { ok: false };
        return { ok: true };
    }

    /**
     * Key rotation: rows made under another key whose person still has an address on file are rehashed under the current key. Rows of
     * deleted accounts cannot be (the address is gone), so the previous key must stay configured while any remain. Returns counts.
     */
    async function rehashSuppressions() {
        const cfg = readConfig(env);
        const current = hashKeys(cfg)[0];
        if (!current) return { refused: 'no_hash_key' };
        const rows = await client.from('return_mail_suppressions').select('id, user_id, email_hash, hash_key_id').neq('hash_key_id', current.id);
        if (rows.error) return { refused: 'unreadable' };
        const out = { rehashed: 0, kept_under_old_key: 0 };
        for (const r of rows.data || []) {
            if (!r.email_hash || !r.user_id) { if (r.email_hash) out.kept_under_old_key++; continue; }
            const u = await client.from('users').select('email').eq('user_id', r.user_id).limit(1);
            const email = !u.error && u.data?.[0]?.email;
            if (!email) { out.kept_under_old_key++; continue; }
            const up = await client.from('return_mail_suppressions').update({ email_hash: addressHash(current.key, email), hash_key_id: current.id }).eq('id', r.id);
            if (up.error) out.kept_under_old_key++; else out.rehashed++;
        }
        return out;
    }

    async function unsubscribe(userId) {
        if (typeof userId !== 'string' || !UUID.test(userId)) return { ok: false };
        // The address (known while the account exists) is kept as a hash, so the unsubscribe also covers a later sign-up with it.
        let email = null;
        try { const u = await client.from('users').select('email').eq('user_id', userId).limit(1); email = !u.error && u.data?.[0]?.email ? u.data[0].email : null; } catch { /* the person id alone still suppresses */ }
        const r = await suppress({ userId, email, reason: 'unsubscribed' });
        if (r.ok && !r.already) emit('return_mail_unsubscribed', { userId, props: { mail_reason: 'unsubscribed' } });
        return { ok: r.ok };
    }

    /** A webhook payload from the mail provider. Permanent bounces and complaints suppress the person and the address; everything else is ignored. */
    async function handleProviderEvent(evt) {
        try {
            const type = evt?.type;
            const data = evt?.data || {};
            let reason = null;
            if (type === 'email.complained') reason = 'complained';
            else if (type === 'email.bounced' && String(data?.bounce?.type || '').toLowerCase() === 'permanent') reason = 'bounced';
            if (!reason) return { handled: false };
            const tags = Array.isArray(data.tags) ? Object.fromEntries(data.tags.filter((x) => x && typeof x.name === 'string').map((x) => [x.name, x.value])) : (data.tags || {});
            const to = Array.isArray(data.to) ? data.to[0] : data.to;
            const email = typeof to === 'string' && EMAIL.test(to.trim()) ? to.trim() : null;
            let userId = typeof tags.user_id === 'string' && UUID.test(tags.user_id) ? tags.user_id.toLowerCase() : null;
            if (!userId && email) {
                const u = await client.from('users').select('user_id').eq('email', email).limit(1);
                userId = !u.error && u.data?.[0]?.user_id && UUID.test(u.data[0].user_id) ? u.data[0].user_id : null;
            }
            if (!userId && !email) return { handled: false };
            const r = await suppress({ userId, email, reason });
            if (!r.ok) return { handled: false };
            if (!r.already && userId) emit('return_mail_suppressed', { userId, props: { mail_reason: reason } });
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

    /**
     * Account deletion: the person's send log goes; the suppression keeps its address hash (and loses the user id), so someone who
     * unsubscribed or bounced and signs up again with the same address is still not written to. A row with no address hash has nothing
     * left to protect and is deleted. A missing table (migration not applied) is not an error.
     */
    async function deleteForUser(userId) {
        try {
            if (typeof userId !== 'string' || !UUID.test(userId)) return false;
            let ok = true;
            const sends = await client.from('return_mail_sends').delete().eq('user_id', userId);
            if (sends.error && !MISSING(sends.error)) ok = false;
            const rows = await client.from('return_mail_suppressions').select('id, email_hash').eq('user_id', userId);
            if (rows.error) return ok && !!MISSING(rows.error);
            for (const r of rows.data || []) {
                const res = r.email_hash ? await client.from('return_mail_suppressions').update({ user_id: null }).eq('id', r.id) : await client.from('return_mail_suppressions').delete().eq('id', r.id);
                if (res.error && !MISSING(res.error)) ok = false;
            }
            return ok;
        } catch { return false; }
    }

    return { run, rehashSuppressions, findLapsed, handleProviderEvent, unsubscribe, click, deleteForUser, fingerprint: () => templateFingerprint(templates) };
}
