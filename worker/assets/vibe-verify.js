/* vibe-verify.js - adds vibe.verify to the vibe.js SDK. It is NOT part of vibe.js: the generator appends it to an app's vibe.js only
 * when the verify feature is switched on and the app uses vibe.verify, so every other app ships exactly the plain vibe.js.
 *
 *   vibe.verify.email(address)                       -> {verdict: 'ok'|'risky'|'invalid'|'unknown', reason}   (works signed out)
 *   vibe.verify.find({business, country, website?})  -> {address, source_url, verdict, reason}                 (signed-in user only; general business addresses only)
 *   vibe.verify.report({address, outcome})           -> {ok: true}   outcome: 'bounced' | 'complained' | 'unsubscribed' (the signed-in user's OWN address only; reports about other addresses are ignored)
 *
 * Fail open: when the service is not there (not switched on, rolled back, a 5xx, offline, a timeout) or the app's owner is not verified yet,
 * email and find RESOLVE {verdict: 'unknown', reason: 'unavailable' | 'creator_not_verified'} instead of rejecting, so a form never breaks
 * because of this optional service. Treat 'unknown' as "let them continue". Real limits still REJECT like the rest of the SDK:
 * err.status 429 with err.code verify_monthly_quota | find_monthly_quota | find_daily_cap | verify_request_cap | verify_rate_limited_ip |
 * verify_rate_limited_user, err.message a plain sentence, err.retryAfter in seconds; 401 unauthorized (find while signed out); 400 invalid_input.
 * Plain ES5, no dependencies; it only needs window.vibe (from vibe.js) and uses the same session key and base URL conventions.
 */
(function () {
  var v = window.vibe;
  if (!v || v.verify) return;
  var BASE = window.VIBE_BASE || 'https://vibe-proxy.vibebuild.cc';
  var host = location.hostname;
  var appId = window.VIBE_APP_ID || (/\.vibebuild\.cc$/.test(host) ? host.replace(/\.vibebuild\.cc$/, '') : null);
  var TOKEN_KEY = 'vibe:session:' + appId;

  function fail(msg, status, code, retryAfter) {
    var e = new Error(msg);
    e.status = status; e.code = code;
    if (retryAfter != null) e.retryAfter = retryAfter;
    return e;
  }
  function getToken() {
    try { return (window.localStorage && window.localStorage.getItem(TOKEN_KEY)) || null; } catch (e) { return null; }
  }
  function dropToken() {
    try { if (window.localStorage) window.localStorage.removeItem(TOKEN_KEY); } catch (e) { /* storage blocked */ }
  }

  var MESSAGES = {
    verify_monthly_quota: 'This app has used its free email checks for this month. They renew at the start of next month.',
    find_monthly_quota: 'This app has used its free address lookups for this month. They renew at the start of next month.',
    find_daily_cap: 'This app has reached its lookup limit for today. Please try again tomorrow.',
    verify_request_cap: 'This app has reached its limit for checks today. Please try again tomorrow.',
    verify_rate_limited_ip: 'Too many checks from this network right now. Please try again in a while.',
    verify_rate_limited_user: 'You are doing that too often. Please try again in a while.'
  };

  // One POST. Resolves the parsed JSON; rejects with Error{status, code, retryAfter}. status 0 = offline or timed out.
  function post(op, payload, token) {
    if (!appId) return Promise.reject(fail('vibe.verify: app id unknown (set window.VIBE_APP_ID for custom domains)', 0, 'no_app_id'));
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, window.VIBE_TIMEOUT_MS || 40000);
    var headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(BASE + '/' + encodeURIComponent(appId) + '/verify/' + op, { method: 'POST', headers: headers, body: JSON.stringify(payload), signal: ctrl.signal }).then(function (r) {
      var json = /json/i.test(r.headers.get('content-type') || '');
      return (json ? r.json().catch(function () { return {}; }) : r.text().then(function () { return {}; })).then(function (data) {
        if (!r.ok) {
          var ra = parseInt(r.headers.get('retry-after'), 10);
          var code = (data && data.error) || 'http_' + r.status;
          throw fail(MESSAGES[code] || code, r.status, code, isNaN(ra) ? null : ra);
        }
        return data;
      });
    }, function (e) {
      throw e && e.name === 'AbortError' ? fail('vibe.verify: request timed out', 0, 'timeout') : fail('vibe.verify: network error', 0, 'network');
    }).then(function (x) { clearTimeout(timer); return x; }, function (e) { clearTimeout(timer); throw e; });
  }

  // "The service is not there": offline, timed out, not switched on or rolled back (404), any 5xx, or the owner is not verified yet.
  function absent(e) {
    return !!e && (e.status === 0 || e.status === 404 || e.status >= 500 || (e.status === 403 && (e.code === 'creator_not_verified' || e.code === 'app_disabled')));
  }
  function reasonOf(e) { return e && e.code === 'creator_not_verified' ? 'creator_not_verified' : 'unavailable'; }

  function email(address) {
    return Promise.resolve().then(function () {
      if (typeof address !== 'string' || !address.trim()) throw fail('vibe.verify.email(address): address must be a non-empty string', 0, 'bad_request');
      // no session is sent: a stale one must never make a sign-up form fail, and the address check does not need one
      return post('email', { address: address }, null).then(null, function (e) {
        if (absent(e)) return { verdict: 'unknown', reason: reasonOf(e) };
        throw e;
      });
    });
  }

  function find(o) {
    return Promise.resolve().then(function () {
      if (!o || typeof o !== 'object' || typeof o.business !== 'string' || !o.business.trim() || typeof o.country !== 'string' || !o.country.trim()) {
        throw fail('vibe.verify.find({business, country, website}): business and country must be non-empty strings', 0, 'bad_request');
      }
      if (o.website !== undefined && o.website !== null && typeof o.website !== 'string') throw fail('vibe.verify.find: website must be a string', 0, 'bad_request');
      var t = getToken();
      if (!t) throw fail('vibe.verify.find: the user must be signed in', 401, 'unauthorized');
      var p = { business: o.business, country: o.country };
      if (o.website) p.website = o.website;
      return post('find', p, t).then(null, function (e) {
        if (e && e.status === 401) dropToken();
        if (absent(e)) return { address: null, source_url: null, verdict: 'unknown', reason: reasonOf(e) };
        throw e;
      });
    });
  }

  function report(o) {
    return Promise.resolve().then(function () {
      if (!o || typeof o !== 'object' || typeof o.address !== 'string' || !o.address.trim() || typeof o.outcome !== 'string') {
        throw fail('vibe.verify.report({address, outcome}): address and outcome must be strings', 0, 'bad_request');
      }
      var t = getToken();
      if (!t) throw fail('vibe.verify.report: the user must be signed in', 401, 'unauthorized');
      return post('report', { address: o.address, outcome: o.outcome }, t).then(null, function (e) {
        if (e && e.status === 401) dropToken();
        if (absent(e)) return { ok: false };
        throw e;
      });
    });
  }

  v.verify = { email: email, find: find, report: report };
})();
