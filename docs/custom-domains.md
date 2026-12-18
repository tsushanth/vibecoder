# Custom domains: how it works, and the live check

Creators connect their own address (for example `www.yourbrand.com`) to a published app. Everything except the real-DNS step is covered by tests with fake resolvers and a fake certificate API; the live check below is the only proof that the whole chain works.

## Flow

1. Creator adds a domain on the publish screen (web) or the app's domain section (Android). Stored in `custom_domains` as `pending` with a verification token. One domain per app.
2. The creator adds DNS records at their provider: a CNAME from the name to `<app>.vibebuild.cc` (subdomains such as `www`), or A and AAAA records at the platform addresses (root domains). With the reworked flow they also add a TXT record `_vibebuilder.<name>` holding the per-claim token (see below).
3. Verify: the API looks up the name. When it points at the platform, it asks the hosting provider for a certificate (`POST /apps/vibecoder-deploy/certificates/acme`, then checks it). `pending` becomes `ssl_provisioning`, then `active` once a certificate is issued.
4. The deploy server (`deploy-server`) refreshes a hostname-to-app map from the API every 60 seconds. A request whose Host header is a mapped domain is served as that app: the "Built with" bar, the preset app id for the SDK, and the visit-counting script are added exactly as on `<app>.vibebuild.cc`. The visit beacon is accepted only when the page's origin equals the host, and is counted for the app behind the host.
5. The API also tells the data proxy the app's custom domain so the SDK is allowed from it.

## Reworked flow (flag `CUSTOM_DOMAINS_V2`, default off)

Set `CUSTOM_DOMAINS_V2=1` on the API to turn on:

- Creator-facing states: `pending_dns`, `waiting_certificate`, `live`, `failed`, each with a `reason` code and a plain sentence (status and verify responses carry `state`, `reason`, `problems`, `retryable`, `nextCheckInMs`).
- Per-provider instructions (`guide`): which name to type (`www` or `@`), CNAME versus A/AAAA, TTL, and the usual traps (leftover records, Cloudflare proxy, forwarding).
- `GET /api/domains/:id/check?userId=`: read-only self-check that says exactly which record is missing or wrong (no record, wrong CNAME target, parked-page address, proxied record, only the TXT present, domain not registered, resolver trouble).
- Add refuses an ending that does not exist (`.ekdd`) and warns when the root domain is not registered.
- Both are needed before any certificate is requested: the name must point here (CNAME, or A and AAAA) AND the per-claim ownership TXT must be present. A record at a shared address shows only where a name goes, not who asked, so a leftover record could otherwise be claimed by another account. A TXT alone, or a pointing record alone, does not start certificate issuance; the answer names the missing record and gives the exact name and value (`ownership_txt_missing`).
- An account can hold at most 3 custom domains (`CUSTOM_DOMAINS_MAX_PER_ACCOUNT`).
- Certificate-service errors, rate limits and validation errors are reported with a reason instead of a server error.
- A background pass every minute re-checks unfinished domains on a backoff (every minute for the first 15 minutes, then 5 minutes, 30 minutes, 6 hours). Domains whose DNS was never seen become `failed` after 7 days; a domain still not live after 21 days is released (row and certificate removed).

Tunables (milliseconds): `CUSTOM_DOMAINS_FAIL_AFTER_MS`, `CUSTOM_DOMAINS_REMOVE_AFTER_MS`, `CUSTOM_DOMAINS_CERT_STALL_MS`.

With the flag off, every response and behaviour is what it was before, except two web fixes that are not flagged: the web publish screen now shows the records and the Check button for any state that is not live (it used to show nothing while a certificate was being issued, a dead end), and shows the root-domain A/AAAA records when a root domain was entered.

## Cleanup (not behind the flag)

- Unpublishing an app, deleting a project and deleting an account each remove the app's custom domain first: the certificate, the row and the data-proxy entry (`releaseDomainsForProjects`). It never blocks the user's own action; a certificate that could not be removed is counted and the row is still removed.
- The deploy server's hostname map only includes domains whose app is currently published.

## Measured

`domain_added` and `domain_verified` in `app_events` (no domain name or content). `pwa_installed` is documented in docs/pwa-install.md.

## What the owner has to do

Nothing is needed to deploy with the flag off. To run the live check and then turn the flow on:

1. Provide one spare domain you control (a subdomain of it is enough, for example `vbtest.<your-domain>`), and its DNS login or someone who can add records.
2. Confirm the certificate spend: Fly certificates are free for the first 10 single hostnames per organisation, then about $0.10 per hostname per month. The cap of 3 per account bounds growth; a platform-wide count can be read with `flyctl certs list -a vibecoder-deploy`.
3. Run the steps below. Only after step 8 passes, set `CUSTOM_DOMAINS_V2=1` on the API (`flyctl secrets set CUSTOM_DOMAINS_V2=1 -a vibecoder-api`, which also restarts it) and deploy the web app with the new records panel (it ships with the next web deploy, which is gated on the approved privacy sentence).
4. The wording of every new label and sentence is listed in `~/Documents/reports/replit-parity-1203/wording-1207-code-domains.md` and needs your exact-text OK before the flag goes on.

## Live check (operator)

Use one real, spare domain you control. Prefer a subdomain of it you do not use for anything else (for example `vbtest.<your-domain>`), so nothing else is affected. Do not use a domain that already serves a site.

Before you start (read-only):

1. `flyctl certs list -a vibecoder-deploy` shows only the platform wildcard certificate.
2. `flyctl ips list -a vibecoder-deploy` shows the same addresses the guide shows (IPv4 `66.241.125.51`, IPv6 `2a09:8280:1::117:24da:0` at the time of writing). If they differ, set `DEPLOY_IPV4` / `DEPLOY_IPV6` on the API.
3. `flyctl secrets list -a vibecoder-api` includes `FLY_API_TOKEN`. Whether that token is allowed to manage certificates is only learned in step 4.

Steps:

1. Merge and deploy this change; set `CUSTOM_DOMAINS_V2=1` on the API.
2. Publish a throwaway app (for example subdomain `domaintest`).
3. On the publish screen add `vbtest.<your-domain>`. Expect state `pending_dns`, a CNAME row (Name `vbtest`, Value `domaintest.vibebuild.cc`) and a TXT row (Name `_vibebuilder.vbtest`, Value `vibe-verify-...`).
4. Press "See what we can see" before touching DNS. Expect: "No DNS record found yet" with the CNAME instruction (or "domain not registered" if the root domain does not exist). Press Check DNS. Expect `pending_dns`, reason `no_record`. If this step returns a server error or `provider_unavailable` with correct DNS later, the certificate token lacks permission: stop and report.
5. At your DNS provider add `CNAME vbtest -> domaintest.vibebuild.cc` and `TXT _vibebuilder.vbtest -> <the value shown>`, TTL 300. To see the ownership check work, add only the CNAME first and press Check DNS: expect reason `ownership_txt_missing` and no certificate request (`flyctl certs list -a vibecoder-deploy` stays unchanged). Then add the TXT. If it is Cloudflare, leave the cloud grey (DNS only). First, deliberately do it wrong once if you want the failure messages: point it at `example.com` (expect `cname_wrong_target`) or turn the orange cloud on (expect `cloudflare_proxied`).
6. Press "See what we can see". Expect "Your DNS is correct". Press Check DNS. Expect `waiting_certificate`, then within about 1 to 3 minutes `live`. The screen re-checks by itself for three minutes.
7. Wait up to 2 minutes (the deploy server's map refreshes every minute and the API cache about a minute), then:
   - `curl -sI https://vbtest.<your-domain>` returns 200 and the certificate is valid (`openssl s_client -connect vbtest.<your-domain>:443 -servername vbtest.<your-domain> </dev/null 2>/dev/null | openssl x509 -noout -issuer -dates`).
   - `curl -s https://vbtest.<your-domain> | grep -c "Built with"` is 1, and the page source contains `window.VIBE_APP_ID` and `/__vb/visit`.
   - Open it in a normal phone or desktop browser (not through the VibeBuild app, not from an owner link). Check the app's visit count: it counts per UTC day, so read it after the browser visit and again after midnight UTC if the screen has not updated. A request through `curl` is not a visit by design.
8. Remove the domain on the screen. Expect: `flyctl certs list -a vibecoder-deploy` no longer lists it, and within two minutes the hostname returns 404.
9. Optional root-domain run: repeat with the root domain of a second spare domain using the A and AAAA rows. Expect the same states.
10. Optional dead-attempt run: add a domain, set no DNS, leave it. Expect `pending_dns` for 7 days, then `failed`; release after 21 days. To see it sooner, set `CUSTOM_DOMAINS_FAIL_AFTER_MS` and `CUSTOM_DOMAINS_REMOVE_AFTER_MS` to small values on a test deployment of the API only.

Roll back: unset `CUSTOM_DOMAINS_V2` (or set it to `0`) and restart. All responses return to the previous shape; rows and certificates are left as they are.

## Known gaps

- Only the exact name entered is served. Entering `www.yourbrand.com` does not serve `yourbrand.com`: that name has no certificate here. The guide tells creators to forward the root name to `www` at their provider.
- One domain per app.
- Android shows the new states as "waiting for DNS" or "issuing certificate" and does not yet show the per-record reason or call the self-check route.
- Instruction text from the API is English; the web labels are translated, the API sentences are not.
- Root-domain vs subdomain wording uses one shared table of multi-label public suffixes (`backend/services/domainSuffix.mjs`, byte-identical copy in `web/src/lib/`; a test fails if they differ). It is a hand-kept subset of the ICANN section of the public-suffix list, not the whole list: an ending missing from it is treated as a one-label ending, so a root domain under it would be shown as a subdomain. It only changes the wording; verification accepts either record type.
