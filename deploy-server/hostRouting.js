// Which published app a request is for, from its Host header. On Fly the custom hostname arrives as Host unchanged;
// x-forwarded-host is honoured first for the older Cloudflare Worker route, which sets it.
export function subdomainFromHost(host, baseDomain) {
  if (!host) return null;
  const hostname = host.split(":")[0];
  if (hostname === baseDomain) return null;
  if (hostname.endsWith(`.${baseDomain}`)) {
    const sub = hostname.slice(0, -(baseDomain.length + 1));
    if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i.test(sub)) return sub.toLowerCase();
  }
  return null;
}

/** @returns {{ rawHost: string, host: string, subdomain: string|null, custom: boolean }} */
export function siteFor(headers, domainMap, baseDomain) {
  const rawHost = headers["x-forwarded-host"] || headers.host || "";
  const host = rawHost.split(":")[0].toLowerCase();
  const mapped = domainMap.get(host);
  return { rawHost, host, subdomain: mapped || subdomainFromHost(rawHost, baseDomain), custom: Boolean(mapped) };
}

/**
 * www.<baseDomain> is the builder's own site under another name (vibebuild.cc lives on the vibebuild-web app); the wildcard DNS sends it
 * here, where it used to answer "Project Not Found" (404). "www" is a reserved subdomain (backend services/reservedSubdomains.js), so no
 * published app can own it. Returns the https apex URL to 301 to, with the same path and query, or null for any other host.
 */
export function wwwRedirectTarget(headers, baseDomain, originalUrl) {
  const rawHost = headers["x-forwarded-host"] || headers.host || "";
  const host = String(rawHost).split(":")[0].toLowerCase();
  if (host !== `www.${baseDomain}`) return null;
  const path = typeof originalUrl === "string" && originalUrl.startsWith("/") && !originalUrl.startsWith("//") ? originalUrl : "/";
  return `https://${baseDomain}${path}`;
}
