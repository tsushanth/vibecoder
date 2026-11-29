// find({ business, country, website? }) -> one GENERAL business address with the page it was read from, or nothing.
//
// Pipeline (site crawl first, search second):
//   1. website: the one given, else the best organic result of a search for "<business> <country>" (social networks and directories
//      are skipped, and the host or title must match the business name).
//   2. crawl the home page and up to 3 contact/about pages of that site (robots.txt, 1 request per second per host, SSRF guard).
//   3. no own-domain general address found: ask the search provider for pages of THAT domain only and read the addresses from their text.
//   4. verify at most 3 candidates (best role first); the first verdict "ok" wins, a catch-all ("risky") is returned only if nothing is ok.
// Rules that never bend: only addresses printed on the business's own domain, only role mailboxes from the allowlist (no personal
// names), nothing guessed, nothing returned that is on the suppression list.
import { extractEmails, isGeneralBusinessAddress, generalRank, siteHostOf } from './address.js';
import { checkUrl } from '../vibe-proxy/ssrf.js';

export const MAX_VERIFIES_PER_FIND = 3;
export const MAX_EXTRA_PAGES = 3;
const NOISE_HOSTS = ['facebook.com', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'youtube.com', 'tiktok.com', 'pinterest.com', 'yelp.com', 'tripadvisor.com', 'yellowpages.com', 'google.com', 'goo.gl', 'maps.apple.com', 'wikipedia.org', 'trustpilot.com', 'foursquare.com', 'mapquest.com', 'bing.com', 'yahoo.com', 'booking.com', 'eventbrite.com', 'linktr.ee', 'wixsite.com'];
const STOP = new Set(['the', 'and', 'ltd', 'limited', 'llc', 'inc', 'pty', 'co', 'company', 'of', 'in', 'at', 'for', 'a']);
const CONTACT_LINK = /(?:contact|about|reach|enquir|inquir|get-in-touch|find-us|visit)/i;
const COUNTRY = /^(?:[A-Za-z]{2}|[A-Za-z][A-Za-z .'-]{1,54})$/;

export function validateFindInput(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, detail: 'input' };
    const rawBusiness = typeof input.business === 'string' ? input.business.trim() : '';
    const business = rawBusiness.replace(/ +/g, ' ');
    if (business.length < 2 || business.length > 120 || /[\u0000-\u001f<>@]/.test(business)) return { ok: false, detail: 'business' };
    const country = typeof input.country === 'string' ? input.country.trim() : '';
    if (!COUNTRY.test(country)) return { ok: false, detail: 'country' };
    let website = null;
    if (input.website !== undefined && input.website !== null && input.website !== '') {
        if (typeof input.website !== 'string' || input.website.length > 300) return { ok: false, detail: 'website' };
        try {
            const raw = /^[a-z][a-z0-9+.-]*:\/\//i.test(input.website.trim()) ? input.website.trim() : `https://${input.website.trim()}`;
            const u = new URL(raw);
            if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, detail: 'website' };
            website = `https://${u.hostname.toLowerCase()}/`;
        } catch { return { ok: false, detail: 'website' }; }
    }
    return { ok: true, business, country, website };
}

const tokens = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((t) => t.length >= 3 && !STOP.has(t));
const noisy = (host) => NOISE_HOSTS.some((n) => host === n || host.endsWith(`.${n}`));

function matchesBusiness(result, toks) {
    let host; try { host = new URL(result.url).hostname.toLowerCase(); } catch { return false; }
    if (noisy(host)) return false;
    const flat = host.replace(/[^a-z0-9]/g, '');
    if (toks.some((t) => t.length >= 4 && flat.includes(t))) return true;
    const title = String(result.title || '').toLowerCase();
    return toks.length >= 2 && toks.every((t) => title.includes(t));
}

/**
 * deps: { searcher, verifier, crawler, isSuppressed(address) -> Promise<boolean> (optional) }.
 * Returns { address, source_url, verdict, reason, calls: { search, verify, pages } }. Provider failures never throw out of here except
 * as a thrown ProviderError for the FIRST call of a kind with nothing found yet (the service turns it into "unknown").
 */
export function createFinder({ searcher, verifier, crawler, resolve, isSuppressed = async () => false }) {
    /**
     * opts.signal: the deadline of the whole find; every crawl, search and verification gets it, and the find ends with reason "timeout"
     * when it fires. A provider failure throws the ProviderError with `calls` (what was attempted) and `failedCall` ("search" or "verify")
     * attached, so the caller can account for the paid calls that did happen.
     */
    return async function find(input, { signal } = {}) {
        const calls = { search: 0, verify: 0, pages: 0 };
        let current = null;
        try { return await run(input, signal, calls, (c) => { current = c; }); } catch (e) { if (e && typeof e === 'object') { e.calls = { ...calls }; e.failedCall = current; } throw e; }
    };

    async function run(input, signal, calls, setCurrent) {
        const done = (r) => ({ address: null, source_url: null, verdict: 'unknown', reason: 'not_found', ...r, calls });
        const v = validateFindInput(input);
        if (!v.ok) return done({ reason: 'invalid_input' });
        let site = v.website;
        const toks = tokens(v.business);

        if (!site) {
            calls.search += 1; setCurrent('search');
            const results = await searcher.search({ query: `${v.business} ${v.country}`, numResults: 5, signal }); setCurrent(null);
            const hit = results.find((r) => matchesBusiness(r, toks));
            if (!hit) return done({ reason: 'site_not_found' });
            site = `https://${new URL(hit.url).hostname.toLowerCase()}/`;
        } else {
            const g = await checkUrl(site, { resolve });
            if (!g.ok) return done({ reason: 'blocked_host' });
        }
        const host = siteHostOf(new URL(site).hostname);

        // candidates: address -> { source, rank }
        const found = new Map();
        const take = (text, sourceUrl) => {
            for (const e of extractEmails(text)) if (isGeneralBusinessAddress(e, host) && !found.has(e)) found.set(e, { source: sourceUrl, rank: generalRank(e.split('@')[0]) });
        };

        if (signal?.aborted) return done({ reason: 'timeout' });
        const home = await crawler.get(site, { signal }); calls.pages += 1;
        if (home.ok) {
            take(home.text, home.url);
            if (!found.size) {
                const links = [];
                for (const m of home.text.matchAll(/href\s*=\s*["']([^"'#]{1,200})["']/gi)) {
                    let u; try { u = new URL(m[1], home.url); } catch { continue; }
                    if (u.protocol !== 'https:' || siteHostOf(u.hostname) !== host || !CONTACT_LINK.test(u.pathname)) continue;
                    u.hash = '';
                    const s = u.toString();
                    if (!links.includes(s) && s !== home.url) links.push(s);
                    if (links.length >= MAX_EXTRA_PAGES) break;
                }
                for (const l of links) {
                    if (signal?.aborted) return done({ reason: 'timeout' });
                    const p = await crawler.get(l, { signal }); calls.pages += 1;
                    if (p.ok) take(p.text, p.url);
                    if (found.size) break;
                }
            }
        }

        if (!found.size && signal?.aborted) return done({ reason: 'timeout' });
        if (!found.size) {
            calls.search += 1; setCurrent('search');
            let results = [];
            try { results = await searcher.search({ query: `${v.business} contact email`, numResults: 5, includeDomains: [host], withText: true, signal }); } catch (e) { if (!home.ok) throw e; }
            setCurrent(null);
            for (const r of results) {
                let ru; try { ru = new URL(r.url); } catch { continue; }
                const rh = siteHostOf(ru.hostname);
                if (ru.protocol !== 'https:') continue;                                  // source_url is shown as a link: https only
                if (rh === host || rh.endsWith(`.${host}`)) take(r.text, ru.toString());  // only pages of the business's own domain
            }
        }

        const ordered = [...found.entries()].sort((a, b) => a[1].rank - b[1].rank || (a[0] < b[0] ? -1 : 1));
        if (!ordered.length) return done({ reason: home.ok ? 'no_general_address_published' : 'site_unreachable' });

        let risky = null; let checked = 0; let sawInvalid = false;
        for (const [address, meta] of ordered) {
            if (checked >= MAX_VERIFIES_PER_FIND) break;
            if (await isSuppressed(address)) continue;
            if (signal?.aborted) break;
            checked += 1; calls.verify += 1; setCurrent('verify');
            let result;
            try { ({ result } = await verifier.verify(address, { signal })); } catch (e) { if (checked === 1) throw e; setCurrent(null); break; } // keep what an earlier check found
            setCurrent(null);
            if (result === 'ok') return done({ address, source_url: meta.source, verdict: 'ok', reason: 'deliverable' });
            if ((result === 'catch_all' || result === 'disposable') && !risky) risky = { address, source_url: meta.source };
            if (result === 'invalid') sawInvalid = true;
        }
        if (risky) return done({ ...risky, verdict: 'risky', reason: 'catch_all_or_unconfirmed' });
        return done({ verdict: sawInvalid ? 'invalid' : 'unknown', reason: sawInvalid ? 'published_address_invalid' : 'could_not_verify' });
    }
}
