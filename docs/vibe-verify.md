# vibe.verify: check an email address and find a business's contact address

This is the page text for the platform docs. It is written for people building apps; it names no provider and no price.

`vibe.verify` lets an app check that an email address can receive mail, and look up the general contact address a business has published on its own website. It runs on the platform: the app never holds a key and never sees a provider. It is part of the same `vibe.js` file as `vibe.auth`, `vibe.db` and the rest, and it is **off until the platform turns it on**; apps built before then are not affected. An app is only answered once the app uses `vibe.verify` and its owner has a confirmed email address or phone number.

## Two calls

```js
// 1. Check an address (works signed out). Use it on a sign-up, waitlist or contact form, before you save the address.
const r = await vibe.verify.email("someone@example.com");
// r = { verdict: "ok" | "risky" | "invalid" | "unknown", reason: "deliverable" | "catch_all" | "disposable" | "mailbox_not_found" | "bad_syntax" | "suppressed" | "could_not_confirm" | "unavailable" | ... }

// 2. Find the published general address of ONE business (signed-in users only).
const f = await vibe.verify.find({ business: "Harbour Gym", country: "NZ", website: "harbourgym.example" }); // website is optional
// f = { address: "info@harbourgym.example" | null, source_url: "https://harbourgym.example/contact" | null, verdict, reason }
```

| verdict | meaning | what the app should do |
|---|---|---|
| `ok` | the mailbox accepts mail | continue |
| `risky` | it may not receive mail (the domain accepts everything, or it is a throwaway domain) | continue, and say the address could not be fully confirmed; do not use it for cold email |
| `invalid` | it cannot receive mail (or it is on the do-not-use list) | ask the person to correct it |
| `unknown` | it could not be checked (no checker available right now, a timeout, a pause) | **let the person continue**, never block |

`unknown` is an answer, not an error. When the service is not there (switched off, rolled back, paused, offline, timed out, a server problem, or the app owner is not verified yet) `email` and `find` **resolve** with `verdict: "unknown"` (reason `unavailable`, `paused`, `timeout`, `busy` or `creator_not_verified`) instead of failing, so your app keeps working. Write that branch explicitly: the platform's checks ask for it.

### What `find` returns, and what it never will

- Only a **general business mailbox** (`info@`, `contact@`, `hello@`, `enquiries@`, `office@`, `reception@`, `bookings@`, `sales@`, `support@` and a short list like them) that the business **itself published on its own website**, on its own domain, with the page it was read from (`source_url`).
- **Never a person's address.** There is no way to pass a person's name. Names like `jane.smith@` are not returned, and an address is **never guessed or constructed**.
- The platform reads the business's own pages the way a polite crawler does: it obeys `robots.txt`, makes at most one request per second to any one site, only visits public websites (never private or internal addresses) and sends a plain identifying User-Agent.
- When nothing is published the answer is `address: null`, `verdict: "unknown"`, with a reason such as `no_general_address_published`.

### Bounce feedback

```js
await vibe.verify.report({ address: "someone@example.com", outcome: "bounced" }); // "bounced" | "complained" | "unsubscribed"
```
Lets the signed-in person say that **their own** address bounces or that they want no more mail (`outcome` `bounced`, `complained` or `unsubscribed`). The address is then treated as invalid for **your app** from then on. A report about any other address is accepted and ignored, and a report never changes another app's answers: bounces of other people's addresses are a platform signal, not a user report.

## Limits (per app, adjustable by the platform)

| limit | default |
|---|---|
| email checks per month | 50 |
| address lookups (`find`) per month | 10 |
| lookups per day | 200 |
| verify requests of any kind per day | 500 |
| per network address per hour | 20 checks, 10 lookups |
| per signed-in person per hour | 30 checks, 5 lookups |

There is no bulk call, no list call and no export: **one address, one business, one button press at a time**. Do not call `find` in a loop, over a list of names, on page load or on a timer. Results must not be stored in a public table.

When a limit is reached the call **rejects** with `err.status` 429, `err.code` one of `verify_monthly_quota`, `find_monthly_quota`, `find_daily_cap`, `verify_request_cap`, `verify_rate_limited_ip`, `verify_rate_limited_user`, a plain sentence in `err.message` that you may show, and `err.retryAfter` in seconds. The monthly limits renew at the start of each month (UTC). Network limits count one address across all apps (an IPv6 /64 counts as one address).

## Errors

Only real limits and bugs reject; everything about the service being absent resolves `unknown` (see above).

| `err.status` | `err.code` | meaning |
|---|---|---|
| 429 | see above | a limit was reached |
| 401 | `unauthorized` | `find` or `report` needs a signed-in person (use `vibe.auth`) |
| 400 | `invalid_input` | a field is missing or malformed (a bug in the app) |

Always catch every rejection and keep the rest of the app working.

## What is recorded

Every call that does checking work is counted for your app (the kind of call, the outcome and the day) so that limits and, one day, usage can be shown to you. **No email address, business name, website, network address or page text is stored.** The platform keeps only a one-way keyed fingerprint of an address, to honour bounce reports and the do-not-use list; fingerprints leave the usage records after 90 days. The crawler that reads business websites is described at https://vibebuild.cc/verify-bot, including how to ask us to stop.

There is no charge for `vibe.verify` today. If that ever changes it will be announced first.
