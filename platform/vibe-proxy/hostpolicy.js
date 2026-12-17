// Host policy for app-declared connectors that carry NO creator key (no `secret`).
// A keyless call goes out from the platform's own IPs, so the platform answers for it. Trading, brokerage and
// exchange web services that do not offer an official keyless API, or whose terms exclude US users (the proxy runs in the US),
// are refused here. Connectors with a creator
// key (`secret`) are the creator's own account and terms, and are not affected.
// Each entry matches the host itself and every subdomain of it (case-insensitive); "evilyahoo.com" does not match
// "yahoo.com". Reviewed 2026-12-16 (Gate.io added the same day); add a one-line reason with every entry.
export const BLOCKED_KEYLESS_HOSTS = [
    { host: 'finance.yahoo.com', reason: 'No official Yahoo Finance API; query1/query2 are unofficial scraping endpoints' },
    { host: 'finance.naver.com', reason: 'Naver Finance pages and polling endpoints are not a public API' },
    { host: 'stock.naver.com', reason: 'Naver stock web endpoints are not a public API' },
    { host: 'finance.daum.net', reason: 'Daum Finance web endpoints are not a public API' },
    { host: 'kiwoom.com', reason: 'Brokerage: the Kiwoom REST API needs the account holder\'s app key; no keyless access' },
    { host: 'investing.com', reason: 'No public API; terms forbid automated scraping' },
    { host: 'tradingview.com', reason: 'No public data API; scanner endpoints are internal and terms forbid scraping' },
    { host: 'gateio.ws', reason: 'Gate.io: its terms restrict US users and the platform proxy runs in the US (owner, 2026-12-16)' },
    { host: 'gate.io', reason: 'Gate.io (same exchange, older domain): terms restrict US users; the proxy runs in the US' },
    { host: 'gate.com', reason: 'Gate.io (same exchange, current brand domain): terms restrict US users; the proxy runs in the US' },
];

export const BLOCKED_MESSAGE = 'This service does not allow unofficial access. Use its official API with your own key instead.';

function normalize(host) {
    return String(host || '').trim().toLowerCase().replace(/\.+$/, '');
}

/** Returns the matching policy entry for a host, or null. Exact host or a true subdomain only. */
export function blockedHostEntry(host) {
    const h = normalize(host);
    if (!h) return null;
    for (const e of BLOCKED_KEYLESS_HOSTS) {
        const b = e.host.toLowerCase();
        if (h === b || h.endsWith(`.${b}`)) return e;
    }
    return null;
}

/** True when this connector would make a keyless call to a refused host. Built-ins and keyed connectors pass. */
export function isConnectorBlocked(connector) {
    if (!connector || typeof connector !== 'object' || connector.secret) return false;
    return blockedHostEntry(connector.host) !== null;
}
