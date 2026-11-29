/* Client code for vibe.verify, spliced into platform/sdk/vibe.js (and its byte-identical copy worker/assets/vibe.js) as `vibe.verify`.
 *
 * HOW TO SPLICE (the same three edits as notify/sdk-snippet.js):
 *   1. Paste everything between the "BEGIN SNIPPET" and "END SNIPPET" markers below, unchanged, inside the IIFE, after the notify
 *      block and before the `window.vibe = {` line. Plain ES5; it defines only `verifyEmail`, `verifyFind`, `verifyReport` and `verifyApi`.
 *   2. Add `verify: verifyApi` to the object assigned to `window.vibe`.
 *   3. Add the usage lines to the comment at the top of vibe.js.
 * It relies on what vibe.js already has in scope: post(kind, payload, token), fail(msg, status, code), getToken() and setToken(t).
 *
 * vibe.verify.email(address)                       -> {verdict: 'ok'|'risky'|'invalid'|'unknown', reason}   (works signed out)
 * vibe.verify.find({business, country, website?})  -> {address, source_url, verdict, reason}             (signed-in user only; general business addresses only)
 * vibe.verify.report({address, outcome})           -> {ok:true}   outcome: 'bounced' | 'complained' | 'unsubscribed' (bounce feedback)
 * Errors reject like the rest of the SDK (err.status, err.code, err.retryAfter). Codes: creator_not_verified (403), unauthorized (401),
 * invalid_input (400), verify_unavailable (503), and for 429 one of verify_monthly_quota, find_monthly_quota, find_daily_cap,
 * verify_request_cap, verify_rate_limited_ip, verify_rate_limited_user (err.message is then a plain sentence for the person).
 * With no provider configured or an outage the call RESOLVES {verdict:'unknown', reason:'unavailable'|'provider_error'|'paused'}:
 * treat 'unknown' as "let them continue".
 */
// ---- BEGIN SNIPPET ----
  var VERIFY_MESSAGES = {
    verify_monthly_quota: 'This app has used its free email checks for this month. They renew at the start of next month.',
    find_monthly_quota: 'This app has used its free address lookups for this month. They renew at the start of next month.',
    find_daily_cap: 'This app has reached its lookup limit for today. Please try again tomorrow.',
    verify_request_cap: 'This app has reached its limit for checks today. Please try again tomorrow.',
    verify_rate_limited_ip: 'Too many checks from this network right now. Please try again in a while.',
    verify_rate_limited_user: 'You are doing that too often. Please try again in a while.'
  };
  function verifyPost(kind, payload, token) {
    return post('verify/' + kind, payload, token).then(function (r) { return r; }, function (e) {
      if (e && e.status === 401 && token) setToken(null);
      if (e && e.status === 429 && VERIFY_MESSAGES[e.code]) e.message = VERIFY_MESSAGES[e.code];
      throw e;
    });
  }
  function verifyEmail(address) {
    return Promise.resolve().then(function () {
      if (typeof address !== 'string' || !address.trim()) throw fail('vibe.verify.email(address): address must be a non-empty string', 0, 'bad_request');
      return verifyPost('email', { address: address }, getToken());
    });
  }
  function verifyFind(o) {
    return Promise.resolve().then(function () {
      if (!o || typeof o !== 'object' || typeof o.business !== 'string' || !o.business.trim() || typeof o.country !== 'string' || !o.country.trim()) {
        throw fail('vibe.verify.find({business, country, website}): business and country must be non-empty strings', 0, 'bad_request');
      }
      if (o.website !== undefined && o.website !== null && typeof o.website !== 'string') throw fail('vibe.verify.find: website must be a string', 0, 'bad_request');
      var t = getToken();
      if (!t) throw fail('vibe.verify.find: the user must be signed in', 401, 'unauthorized');
      var p = { business: o.business, country: o.country };
      if (o.website) p.website = o.website;
      return verifyPost('find', p, t);
    });
  }
  function verifyReport(o) {
    return Promise.resolve().then(function () {
      if (!o || typeof o !== 'object' || typeof o.address !== 'string' || !o.address.trim() || typeof o.outcome !== 'string') {
        throw fail('vibe.verify.report({address, outcome}): address and outcome must be strings', 0, 'bad_request');
      }
      return verifyPost('report', { address: o.address, outcome: o.outcome }, getToken());
    });
  }
  var verifyApi = { email: verifyEmail, find: verifyFind, report: verifyReport };
// ---- END SNIPPET ----
