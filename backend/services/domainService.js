import dnsPromises from 'dns/promises';
import crypto from 'crypto';
import net from 'net';
import { supabase as defaultSupabase } from '../config/database.js';
import { createProxyAdmin } from './proxyAdmin.js';
import { syncCustomDomain } from './appRegistry.js';
import { appEvents } from '../lib/appEventsInstance.js';
import { inspectDns, buildDnsGuide, primaryProblem, nextCheckDelayMs } from './domainDns.js';

const FLY_API_BASE = 'https://api.machines.dev/v1';
const STALE_CLAIM_MS = 60 * 60 * 1000; // an unverified claim older than this can be taken over
const DAY_MS = 24 * 60 * 60 * 1000;
const FAIL_AFTER_MS = 7 * DAY_MS; // DNS never pointed here after a week: shown as failed (the creator can still retry)
const REMOVE_AFTER_MS = 21 * DAY_MS; // a domain still not live after three weeks is a dead attempt: its claim and certificate are released
const MAX_PER_ACCOUNT = 3; // domains one account may hold at once (each certificate beyond the provider's free ones is billed to us)
const CERT_STALL_MS = DAY_MS; // pointing here for a day with the certificate still refused: failed, with the provider's reason

// The reworked flow (self-check, clear states, retries, dead-attempt cleanup) is off until CUSTOM_DOMAINS_V2 is turned on.
const FLAG_ON = /^(1|true|on|yes)$/i;

// Custom domains are served by the vibecoder-deploy Fly app. These are its public
// traffic addresses, used for apex-domain (A/AAAA) instructions and verification.
const split = (v, fallback) => (v || fallback).split(',').map((s) => s.trim()).filter(Boolean);

export class DomainConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = 'DomainConfigError';
        this.code = 'DOMAINS_NOT_CONFIGURED';
    }
}

/** A problem with what the creator typed (as opposed to a server fault): clients show it and let them fix it. */
export class DomainInputError extends Error {
    constructor(message, code = 'INVALID_DOMAIN') {
        super(message);
        this.name = 'DomainInputError';
        this.code = code;
    }
}

// ─── Pure helpers ─────────────────────────────────────────────────────

const DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** Accepts what users paste ("https://www.Example.com/"), returns a bare lowercase hostname. */
export function normalizeDomain(input) {
    if (typeof input !== 'string') return '';
    return input
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
        .replace(/[/?#].*$/, '')
        .replace(/:\d+$/, '')
        .replace(/\.$/, '');
}

export function isValidDomain(domain, baseDomain = process.env.BASE_DOMAIN || 'vibebuild.cc') {
    if (!domain || typeof domain !== 'string') return false;
    const cleaned = domain.toLowerCase().trim();
    if (cleaned.length > 253) return false;
    if (cleaned === baseDomain || cleaned.endsWith(`.${baseDomain}`)) return false; // can't use our own domain
    if (cleaned.endsWith('.fly.dev') || cleaned.endsWith('.internal')) return false;
    return DOMAIN_REGEX.test(cleaned);
}

export function generateVerificationToken() {
    return `vibe-verify-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

/** Canonical form so '2A09:8280:1::117:24DA:0' and '2a09:8280:1:0:0:117:24da:0' compare equal. */
export function normalizeIp(ip) {
    const v = net.isIP(ip);
    if (v === 4) return ip;
    if (v === 6) {
        try { return new URL(`http://[${ip}]`).hostname.slice(1, -1); } catch { return ip.toLowerCase(); }
    }
    return String(ip).toLowerCase();
}

/** True when a Fly certificate object describes a served, unexpired certificate. */
export function isCertReady(cert, now = Date.now()) {
    if (!cert) return false;
    const issued = (cert.certificates || []).flatMap((c) => c.issued || []);
    const live = issued.some((i) => !i.expires_at || new Date(i.expires_at).getTime() > now);
    return Boolean(cert.configured) && live;
}

// ─── Service factory (dependencies injectable for tests) ──────────────

export function createDomainService({
    supabase = defaultSupabase,
    dns = dnsPromises,
    fetchFn = (...args) => fetch(...args),
    env = process.env,
    now = () => Date.now(),
    onDomainChange = null, // async ({ subdomain, domain|null }): tells the platform proxy which custom domain an app has
    onEvent = null, // ({ name, userId }): usage measurement (domain_added, domain_verified); names only, never the domain
} = {}) {
    const BASE_DOMAIN = env.BASE_DOMAIN || 'vibebuild.cc';
    const FLY_APP_NAME = env.FLY_DEPLOY_APP_NAME || 'vibecoder-deploy';
    const trafficA = split(env.DEPLOY_IPV4, '66.241.125.51');
    const trafficAAAA = split(env.DEPLOY_IPV6, '2a09:8280:1::117:24da:0');
    const v2 = () => FLAG_ON.test(String(env.CUSTOM_DOMAINS_V2 || ''));
    const failAfterMs = Number(env.CUSTOM_DOMAINS_FAIL_AFTER_MS) || FAIL_AFTER_MS;
    const removeAfterMs = Number(env.CUSTOM_DOMAINS_REMOVE_AFTER_MS) || REMOVE_AFTER_MS;
    const certStallMs = Number(env.CUSTOM_DOMAINS_CERT_STALL_MS) || CERT_STALL_MS;
    const maxPerAccount = Math.max(1, Number(env.CUSTOM_DOMAINS_MAX_PER_ACCOUNT) || MAX_PER_ACCOUNT);
    const measure = (name, userId) => { try { onEvent?.({ name, userId }); } catch { /* measuring never breaks a domain */ } };

    // ── DNS ──
    async function verifyCNAME(domain, expectedSubdomain) {
        try {
            const records = await dns.resolveCname(domain);
            const target = `${expectedSubdomain}.${BASE_DOMAIN}`.toLowerCase();
            return records.some((r) => r.toLowerCase().replace(/\.$/, '') === target);
        } catch (err) {
            if (['ENODATA', 'ENOTFOUND', 'ENOENT', 'ESERVFAIL', 'ETIMEOUT'].includes(err.code)) return false;
            throw err;
        }
    }

    /** Apex domains cannot CNAME, so accept A/AAAA records that point at our servers. */
    async function verifyAddressRecords(domain) {
        const want4 = new Set(trafficA.map(normalizeIp));
        const want6 = new Set(trafficAAAA.map(normalizeIp));
        const safe = async (fn) => { try { return await fn(domain); } catch { return []; } };
        const [a, aaaa] = await Promise.all([safe(dns.resolve4), safe(dns.resolve6)]);
        const okA = a.some((ip) => want4.has(normalizeIp(ip)));
        const okAAAA = aaaa.some((ip) => want6.has(normalizeIp(ip)));
        return okA || okAAAA;
    }

    async function verifyTXTToken(domain, expectedToken) {
        try {
            const records = await dns.resolveTxt(`_vibebuilder.${domain}`);
            return records.some((chunks) => chunks.join('').trim() === expectedToken);
        } catch {
            return false;
        }
    }

    // ── Fly certificates (Machines API) ──
    function flyHeaders() {
        const token = env.FLY_API_TOKEN;
        if (!token) throw new DomainConfigError('Custom domains are not configured on this server');
        // `fly tokens create` emits macaroon tokens that already start with "FlyV1 ".
        const authorization = token.startsWith('FlyV1 ') ? token : `Bearer ${token}`;
        return { Authorization: authorization, 'Content-Type': 'application/json' };
    }

    async function flyRequest(path, method = 'GET', body = null) {
        const options = { method, headers: flyHeaders(), signal: AbortSignal.timeout(20_000) };
        if (body) options.body = JSON.stringify(body);
        const response = await fetchFn(`${FLY_API_BASE}${path}`, options);
        if (!response.ok) {
            const text = await response.text();
            const err = new Error(`Fly.io API error (${response.status}): ${text}`);
            err.status = response.status;
            throw err;
        }
        const text = await response.text();
        return text ? JSON.parse(text) : {};
    }

    const certPath = (domain) => `/apps/${FLY_APP_NAME}/certificates/${encodeURIComponent(domain)}`;

    async function provisionSSLCert(domain) {
        try {
            return await flyRequest(`/apps/${FLY_APP_NAME}/certificates/acme`, 'POST', { hostname: domain });
        } catch (err) {
            // Re-verifying after a partial failure must be safe to repeat.
            if (err.status === 409 || err.status === 422 || /already/i.test(err.message)) {
                return getSSLCertStatus(domain);
            }
            throw err;
        }
    }
    const getSSLCertStatus = (domain) => flyRequest(certPath(domain));
    const checkSSLCert = (domain) => flyRequest(`${certPath(domain)}/check`, 'POST');
    const deleteSSLCert = (domain) => flyRequest(certPath(domain), 'DELETE');

    // ── Database ──
    const instructionsFor = (domain, subdomain, token) => ({
        cnameTarget: `${subdomain}.${BASE_DOMAIN}`,
        txtRecord: `_vibebuilder.${domain}`,
        txtValue: token,
        apexRecords: { a: trafficA, aaaa: trafficAAAA },
    });

    async function ownedActiveDeployment(deploymentId, userId) {
        const { data, error } = await supabase
            .from('deployments')
            .select('id, subdomain')
            .eq('id', deploymentId)
            .eq('user_id', userId)
            .eq('status', 'active')
            .maybeSingle();
        if (error || !data) throw new Error('Deployment not found or not owned by user');
        return data;
    }

    /** Clients may send either the deployment id or the project id (the website sends the latter). */
    async function resolveDeploymentId(idOrProjectId, userId) {
        const { data: byId } = await supabase
            .from('deployments').select('id').eq('id', idOrProjectId).eq('user_id', userId).maybeSingle();
        if (byId) return byId.id;
        const { data: byProject } = await supabase
            .from('deployments').select('id').eq('project_id', idOrProjectId).eq('user_id', userId).eq('status', 'active').maybeSingle();
        return byProject ? byProject.id : idOrProjectId; // unknown: downstream reports "not found"
    }

    async function addDomain(deploymentId, userId, domain) {
        if (!v2()) return addDomainCore(deploymentId, userId, domain);
        const cleanDomain = normalizeDomain(domain);
        await assertRealEnding(cleanDomain);
        const out = await addDomainCore(deploymentId, userId, domain);
        const { data: dep } = await supabase.from('deployments').select('subdomain').eq('id', deploymentId).maybeSingle();
        return {
            ...out,
            state: stateOf(out.verification_status),
            guide: guideFor(out.domain, dep?.subdomain, out.verification_token),
            warnings: await domainWarnings(out.domain),
        };
    }

    async function addDomainCore(deploymentId, userId, domain) {
        const cleanDomain = normalizeDomain(domain);
        const deployment = await ownedActiveDeployment(deploymentId, userId);

        const { data: mine } = await supabase
            .from('custom_domains').select('*').eq('deployment_id', deploymentId).maybeSingle();
        if (mine) {
            if (mine.domain === cleanDomain) {
                return { ...mine, ...instructionsFor(mine.domain, deployment.subdomain, mine.verification_token) };
            }
            throw new Error('This app already has a custom domain. Remove it before adding another');
        }

        const { data: held } = await supabase.from('custom_domains').select('id').eq('user_id', userId);
        if ((held || []).length >= maxPerAccount) {
            throw new DomainInputError(`You can connect up to ${maxPerAccount} custom domains. Remove one to add another.`, 'DOMAIN_LIMIT');
        }

        const { data: existing } = await supabase
            .from('custom_domains').select('id, verification_status, updated_at, ssl_certificate_id').eq('domain', cleanDomain).maybeSingle();
        if (existing) {
            const stale = existing.verification_status !== 'active'
                && now() - new Date(existing.updated_at).getTime() > STALE_CLAIM_MS;
            if (!stale) throw new Error('Domain is already registered');
            // An unverified claim nobody completed must not lock the real owner out. Its certificate request, if any, goes with it.
            if (existing.ssl_certificate_id) { try { await deleteSSLCert(cleanDomain); } catch { /* an orphaned request is harmless */ } }
            await supabase.from('custom_domains').delete().eq('id', existing.id);
        }

        const token = generateVerificationToken();
        const { data, error } = await supabase
            .from('custom_domains')
            .insert({
                deployment_id: deploymentId,
                user_id: userId,
                domain: cleanDomain,
                verification_token: token,
                verification_status: 'pending',
            })
            .select()
            .single();
        if (error) {
            if (error.code === '23505') throw new Error('Domain is already registered');
            throw error;
        }
        measure('domain_added', userId);
        return { ...data, ...instructionsFor(cleanDomain, deployment.subdomain, token) };
    }

    // Best effort: a proxy problem must never break verifying or removing a domain.
    async function announce(event) {
        if (typeof onDomainChange !== 'function') return;
        try { await onDomainChange(event); } catch { /* the next verify repairs it */ }
    }

    async function verifyDomain(deploymentId, userId) {
        const { data: record, error } = await supabase
            .from('custom_domains')
            .select('*, deployments!inner(subdomain)')
            .eq('deployment_id', deploymentId)
            .eq('user_id', userId)
            .maybeSingle();
        if (error || !record) throw new Error('Domain record not found');
        return v2() ? verifyRecordV2(record) : verifyRecordLegacy(record);
    }

    const touchRecord = (record, fields) => supabase
        .from('custom_domains')
        .update({ last_checked_at: new Date(now()).toISOString(), ...fields })
        .eq('id', record.id);

    async function verifyRecordLegacy(record) {
        const touch = (fields) => touchRecord(record, fields);

        if (record.verification_status === 'active') {
            await announce({ subdomain: record.deployments?.subdomain, domain: record.domain });
            return { status: 'active', domain: record.domain, message: 'Domain is live' };
        }

        const subdomain = record.deployments.subdomain;
        const [cnameOk, addressOk, txtOk] = await Promise.all([
            verifyCNAME(record.domain, subdomain),
            verifyAddressRecords(record.domain),
            verifyTXTToken(record.domain, record.verification_token),
        ]);

        if (!cnameOk && !addressOk && !txtOk) {
            await touch({ verification_status: 'pending' });
            return {
                status: 'pending',
                message: 'DNS records not found yet. They can take a few minutes to spread.',
                cnameExpected: `${subdomain}.${BASE_DOMAIN}`,
                apexExpected: { a: trafficA, aaaa: trafficAAAA },
                txtExpected: record.verification_token,
                cnameFound: cnameOk,
                addressFound: addressOk,
                txtFound: txtOk,
            };
        }

        // Ownership proven: request (or re-check) the certificate. Both calls are idempotent.
        await provisionSSLCert(record.domain);
        try { await checkSSLCert(record.domain); } catch { /* status read below decides */ }
        const cert = await getSSLCertStatus(record.domain);

        if (isCertReady(cert, now())) {
            await touch({ verification_status: 'active', ssl_certificate_id: record.domain, updated_at: new Date(now()).toISOString() });
            measure('domain_verified', record.user_id);
            await announce({ subdomain: record.deployments?.subdomain, domain: record.domain });
            return { status: 'active', domain: record.domain, message: 'Domain verified and certificate issued' };
        }

        await touch({ verification_status: 'ssl_provisioning', ssl_certificate_id: record.domain });
        const pointsHere = cnameOk || addressOk;
        return {
            status: 'ssl_provisioning',
            message: pointsHere
                ? 'DNS verified. Issuing the certificate, which usually takes a minute or two.'
                : 'Ownership verified, but the domain does not point at VibeBuild yet. Add the CNAME (or A and AAAA) records so the certificate can be issued.',
            flyStatus: cert.status ?? null,
        };
    }


    // ── Reworked flow (CUSTOM_DOMAINS_V2) ──
    // Creator-facing states: pending_dns -> waiting_certificate -> live, or failed (with a reason code and a plain sentence).
    const STATE_OF = { pending: 'pending_dns', ssl_provisioning: 'waiting_certificate', dns_verified: 'waiting_certificate', active: 'live', failed: 'failed' };
    const stateOf = (status) => STATE_OF[status] || 'pending_dns';

    const guideFor = (domain, subdomain, token) => buildDnsGuide({
        domain,
        cnameTarget: `${subdomain}.${BASE_DOMAIN}`,
        a: trafficA,
        aaaa: trafficAAAA,
        txtName: `_vibebuilder.${domain}`,
        txtValue: token,
    });

    const expectFor = (record, subdomain) => ({
        cnameTarget: `${subdomain}.${BASE_DOMAIN}`,
        a: trafficA,
        aaaa: trafficAAAA,
        txtName: `_vibebuilder.${record.domain}`,
        txtValue: record.verification_token,
        normalizeIp,
    });

    /** A name whose ending (".com", ".io") does not exist can never work; say so before a record is created. */
    async function assertRealEnding(domain) {
        const ending = domain.split('.').pop();
        if (!ending) return;
        try {
            await dns.resolveNs(ending);
        } catch (err) {
            if (err?.code === 'ENOTFOUND') {
                throw new DomainInputError(`".${ending}" is not a real domain ending. Check the spelling, for example www.yourbrand.com.`, 'UNKNOWN_ENDING');
            }
            // Any other failure is our resolver having a bad moment: do not block the creator.
        }
    }

    /** Not blockers: the creator may register the domain a minute from now. They are shown so a typo is caught early. */
    async function domainWarnings(domain) {
        const warnings = [];
        const apex = domain.split('.').slice(-2).join('.');
        try {
            await dns.resolveNs(apex);
        } catch (err) {
            if (err?.code === 'ENOTFOUND') {
                warnings.push({ code: 'domain_not_registered', message: `${apex} does not exist in DNS yet. If you have not registered it, do that first; if you have, check its name servers.` });
            }
        }
        return warnings;
    }

    const summarize = (inspection) => ({
        pointsHere: inspection.pointsHere,
        via: inspection.via,
        found: inspection.records,
        ownershipTxt: inspection.ownershipTxt,
        registered: inspection.registered,
        resolverTrouble: inspection.transient,
    });

    function v2Result(record, subdomain, status, { message, reason = null, problems = [], inspection = null, flyStatus = null, extra = {} }) {
        const ageMs = now() - new Date(record.created_at || now()).getTime();
        return {
            status,
            state: stateOf(status),
            domain: record.domain,
            message,
            reason,
            problems,
            retryable: status !== 'active',
            nextCheckInMs: status === 'active' ? null : nextCheckDelayMs(ageMs),
            dns: inspection ? summarize(inspection) : null,
            flyStatus,
            // Same fields older clients already read from a pending result.
            cnameExpected: `${subdomain}.${BASE_DOMAIN}`,
            apexExpected: { a: trafficA, aaaa: trafficAAAA },
            txtExpected: record.verification_token,
            ...extra,
        };
    }

    async function verifyRecordV2(record) {
        const subdomain = record.deployments?.subdomain;
        const touch = (fields) => touchRecord(record, fields);
        if (record.verification_status === 'active') {
            await announce({ subdomain, domain: record.domain });
            return v2Result(record, subdomain, 'active', { message: 'Your domain is live.' });
        }

        const ageMs = now() - new Date(record.created_at || now()).getTime();
        const inspection = await inspectDns(record.domain, { dns, expect: expectFor(record, subdomain) });

        if (!inspection.pointsHere) {
            const problem = primaryProblem(inspection);
            const giveUp = ageMs > failAfterMs && !inspection.transient;
            const status = giveUp ? 'failed' : 'pending';
            await touch({ verification_status: status });
            return v2Result(record, subdomain, status, {
                inspection,
                reason: giveUp ? 'dns_never_seen' : (problem?.code || 'no_record'),
                problems: inspection.problems,
                message: giveUp
                    ? `We never saw the DNS record for ${record.domain}. ${problem?.fix || ''} Then press Check again.`.trim()
                    : (problem ? `${problem.message} ${problem.fix}` : 'DNS records not found yet. They can take a few minutes to spread.'),
            });
        }

        // Pointing here is not enough: a record at a shared address only shows where the name goes, not who asked. The per-claim ownership
        // TXT must be present before any certificate is requested, so a leftover record cannot be claimed by another account.
        if (!inspection.ownershipTxt) {
            const problem = inspection.problems.find((p) => p.code === 'ownership_txt_missing');
            await touch({ verification_status: 'pending' });
            return v2Result(record, subdomain, 'pending', {
                inspection,
                reason: 'ownership_txt_missing',
                problems: inspection.problems,
                message: problem ? `${problem.message} ${problem.fix}` : 'Add the ownership TXT record, then check again.',
            });
        }

        // Pointing here and owned: request (or re-check) the certificate. All of these calls are safe to repeat.
        let cert;
        try {
            await provisionSSLCert(record.domain);
            try { await checkSSLCert(record.domain); } catch { /* the status read below decides */ }
            cert = await getSSLCertStatus(record.domain);
        } catch (err) {
            if (err instanceof DomainConfigError) throw err;
            // The certificate service is having trouble: not the creator's fault, and the next scheduled check tries again.
            await touch({ verification_status: 'ssl_provisioning', ssl_certificate_id: record.domain });
            return v2Result(record, subdomain, 'ssl_provisioning', {
                inspection,
                reason: 'provider_unavailable',
                message: 'Your DNS is correct. The certificate service did not answer just now; we will keep trying automatically.',
            });
        }

        if (isCertReady(cert, now())) {
            await touch({ verification_status: 'active', ssl_certificate_id: record.domain, updated_at: new Date(now()).toISOString() });
            measure('domain_verified', record.user_id);
            await announce({ subdomain, domain: record.domain });
            return v2Result(record, subdomain, 'active', { inspection, message: 'Your domain is live.', flyStatus: cert.status ?? null });
        }

        const providerErrors = Array.isArray(cert.validation_errors) ? cert.validation_errors.filter((e) => e && e.message) : [];
        const limitedUntil = cert.rate_limited_until && new Date(cert.rate_limited_until).getTime() > now() ? cert.rate_limited_until : null;
        const stalled = ageMs > certStallMs && providerErrors.length > 0;
        const status = stalled ? 'failed' : 'ssl_provisioning';
        await touch({ verification_status: status, ssl_certificate_id: record.domain });
        let reason = 'certificate_pending';
        let message = 'Your DNS is correct. We are issuing the certificate, which usually takes a minute or two.';
        if (limitedUntil) {
            reason = 'certificate_rate_limited';
            message = `Your DNS is correct, but the certificate authority asked us to wait until ${limitedUntil}. We will retry automatically.`;
        } else if (providerErrors.length) {
            reason = stalled ? 'certificate_failed' : 'certificate_retrying';
            message = `Your DNS is correct. The certificate was not issued yet: ${String(providerErrors[0].message).slice(0, 200)}${stalled ? ' Press Check again after fixing it.' : ' We are retrying.'}`;
        }
        return v2Result(record, subdomain, status, { inspection, reason, message, flyStatus: cert.status ?? null });
    }

    /** What the creator sees right now, without changing anything: the self-check behind the "Check DNS" button. */
    async function selfCheck(deploymentId, userId) {
        const { data: record, error } = await supabase
            .from('custom_domains')
            .select('*, deployments!inner(subdomain)')
            .eq('deployment_id', deploymentId)
            .eq('user_id', userId)
            .maybeSingle();
        if (error || !record) throw new Error('Domain record not found');
        const subdomain = record.deployments.subdomain;
        const inspection = await inspectDns(record.domain, { dns, expect: expectFor(record, subdomain) });
        const problem = primaryProblem(inspection);
        const live = record.verification_status === 'active';
        return {
            domain: record.domain,
            status: record.verification_status,
            state: stateOf(record.verification_status),
            dns: summarize(inspection),
            problems: inspection.problems,
            summary: inspection.pointsHere
                ? (live ? 'Your domain points at VibeBuild and is live.' : 'Your DNS is correct. Press Verify to finish setup.')
                : (problem ? `${problem.message} ${problem.fix}` : 'No DNS record found yet.'),
            guide: guideFor(record.domain, subdomain, record.verification_token),
            checkedAt: new Date(now()).toISOString(),
        };
    }

    /** One pass over every domain that is not live yet: re-check the ones due (patient backoff), release dead attempts. */
    async function reconcileDomains({ limit = 50 } = {}) {
        const summary = { checked: 0, activated: 0, failed: 0, removed: 0, errors: 0 };
        if (!v2()) return summary;
        const { data, error } = await supabase
            .from('custom_domains')
            .select('*, deployments!inner(subdomain)')
            .in('verification_status', ['pending', 'ssl_provisioning', 'dns_verified', 'failed']);
        if (error || !data) return summary;
        const t = now();
        for (const record of data.filter((r) => r.verification_status !== 'active').slice(0, limit)) {
            const age = t - new Date(record.created_at).getTime();
            if (age > removeAfterMs) {
                if (record.ssl_certificate_id) { try { await deleteSSLCert(record.domain); } catch { /* an orphaned certificate is harmless */ } }
                await supabase.from('custom_domains').delete().eq('id', record.id);
                summary.removed += 1;
                continue;
            }
            if (record.verification_status === 'failed') continue; // waits for the creator (or removal); no more provider calls
            const since = t - new Date(record.last_checked_at || record.created_at).getTime();
            if (since < nextCheckDelayMs(age)) continue;
            summary.checked += 1;
            try {
                const out = await verifyRecordV2(record);
                if (out.status === 'active') summary.activated += 1;
                if (out.status === 'failed') summary.failed += 1;
            } catch (err) {
                if (err instanceof DomainConfigError) return summary; // not configured: nothing else can work either
                summary.errors += 1;
            }
        }
        return summary;
    }

    async function getDomainStatus(deploymentId, userId) {
        const { data, error } = await supabase
            .from('custom_domains')
            .select('*, deployments!inner(subdomain)')
            .eq('deployment_id', deploymentId)
            .eq('user_id', userId)
            .maybeSingle();
        if (error || !data) return null;
        return {
            id: data.id,
            domain: data.domain,
            status: data.verification_status,
            ...instructionsFor(data.domain, data.deployments.subdomain, data.verification_token),
            sslCertificateId: data.ssl_certificate_id,
            lastCheckedAt: data.last_checked_at,
            createdAt: data.created_at,
            ...(v2() ? {
                state: stateOf(data.verification_status),
                guide: guideFor(data.domain, data.deployments.subdomain, data.verification_token),
                nextCheckInMs: data.verification_status === 'active' ? null
                    : nextCheckDelayMs(now() - new Date(data.created_at).getTime()),
            } : {}),
        };
    }

    async function removeDomain(deploymentId, userId) {
        const { data: record, error } = await supabase
            .from('custom_domains')
            .select('domain, ssl_certificate_id, deployments!inner(subdomain)')
            .eq('deployment_id', deploymentId)
            .eq('user_id', userId)
            .maybeSingle();
        if (error || !record) throw new Error('Domain record not found');

        if (record.ssl_certificate_id) {
            try {
                await deleteSSLCert(record.domain);
            } catch (err) {
                console.warn(`Failed to remove certificate for ${record.domain}:`, err.message);
            }
        }
        await supabase.from('custom_domains').delete().eq('deployment_id', deploymentId).eq('user_id', userId);
        await announce({ subdomain: record.deployments?.subdomain, domain: null });
        return { removed: true, domain: record.domain };
    }

    /**
     * Takes every custom domain off the given projects: the certificate, the row and the platform proxy entry. Used when an app is
     * unpublished, a project is deleted or an account is deleted, so a name never keeps answering, or keeps a certificate, after
     * its app is gone. Never throws; { released, failed } are counts. Call it BEFORE the deployment rows are deleted.
     */
    async function releaseDomainsForProjects(projectIds) {
        const out = { released: 0, failed: 0 };
        try {
            const ids = [...new Set((projectIds || []).filter((x) => typeof x === 'string' && x))];
            if (!ids.length) return out;
            const { data: deps, error: depErr } = await supabase.from('deployments').select('id, subdomain').in('project_id', ids);
            if (depErr) { out.failed += 1; return out; }
            if (!deps?.length) return out;
            const { data: rows, error } = await supabase
                .from('custom_domains').select('id, domain, ssl_certificate_id, deployment_id').in('deployment_id', deps.map((d) => d.id));
            if (error) { out.failed += 1; return out; }
            for (const r of rows || []) {
                try {
                    if (r.ssl_certificate_id) {
                        try { await deleteSSLCert(r.domain); } catch (err) { if (err.status !== 404) out.failed += 1; }
                    }
                    await supabase.from('custom_domains').delete().eq('id', r.id);
                    await announce({ subdomain: deps.find((d) => d.id === r.deployment_id)?.subdomain, domain: null });
                    out.released += 1;
                } catch { out.failed += 1; }
            }
        } catch { out.failed += 1; }
        return out;
    }

    async function getActiveDomainMap() {
        const { data, error } = await supabase
            .from('custom_domains')
            .select('domain, deployments!inner(subdomain, status)')
            .eq('verification_status', 'active');
        if (error || !data) return [];
        // An app that is no longer published must not keep answering on its custom address.
        return data.filter((d) => d.deployments.status === 'active').map((d) => ({ domain: d.domain, subdomain: d.deployments.subdomain }));
    }

    return {
        verifyCNAME, verifyAddressRecords, verifyTXTToken,
        provisionSSLCert, getSSLCertStatus, checkSSLCert, deleteSSLCert,
        resolveDeploymentId, addDomain, verifyDomain, getDomainStatus, removeDomain, getActiveDomainMap,
        selfCheck, reconcileDomains, releaseDomainsForProjects, isV2Enabled: v2,
    };
}

// ─── Default instance used by the routes ──────────────────────────────

const proxyAdmin = createProxyAdmin({ baseUrl: process.env.PROXY_ADMIN_URL, token: process.env.PROXY_ADMIN_TOKEN });
const service = createDomainService({
    onDomainChange: (event) => syncCustomDomain(proxyAdmin, event),
    onEvent: ({ name, userId }) => appEvents.emit(name, { userId, props: {} }),
});
export const {
    verifyCNAME, verifyAddressRecords, verifyTXTToken,
    provisionSSLCert, getSSLCertStatus, checkSSLCert, deleteSSLCert,
    resolveDeploymentId, addDomain, verifyDomain, getDomainStatus, removeDomain, getActiveDomainMap,
    selfCheck, reconcileDomains, releaseDomainsForProjects, isV2Enabled,
} = service;
