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
