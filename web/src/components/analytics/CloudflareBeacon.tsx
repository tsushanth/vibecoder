// Cloudflare Web Analytics (RUM) beacon for the public marketing pages on vibebuild.cc. The site is DNS-only on Cloudflare (served by
// Fly directly), so Cloudflare cannot inject it; it is a plain script tag in the server-rendered HTML instead. The token is public.
// Rendered only by MarketingFooter (public pages), never on signed-in screens (PostHog runs there) and never on the customers'
// *.vibebuild.cc apps (those are not served by this site). It adds to Gaugemint and PostHog and replaces neither.
export const CLOUDFLARE_BEACON_TOKEN = '2306614fd8d247ed964afcea9868b592'; // gitleaks:allow (public beacon token)

export function CloudflareBeacon() {
  return (
    <script
      defer
      src="https://static.cloudflareinsights.com/beacon.min.js"
      data-cf-beacon={JSON.stringify({ token: CLOUDFLARE_BEACON_TOKEN })}
    />
  );
}
