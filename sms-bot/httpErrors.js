/**
 * Server errors to the app-failure-reporter Worker as kind backend_error (one per 5xx answered), and crashes as kind crash.
 * Keep this file identical in deploy-server and sms-bot (each deploys on its own); a test enforces it. failureReporter.js (shared
 * with the box worker) is unchanged and still carries the flow-level `failure` reports.
 *
 * - every response with status >= 500: a finish hook sends ONE report, flow = "<METHOD> <route template>" (`GET /p/:subdomain/*`), never
 *   the raw path; an error a handler threw (sync or a rejected promise: Express 4 does not catch those, wrapAsync does) goes to the
 *   error handler, answers a generic 500 with a request id, and the same finish hook reports it with the error class and frames.
 * - process: unhandledRejection -> backend_error "process unhandledRejection" (keeps serving); uncaughtException -> crash, then exit 1.
 * - never request bodies, query strings, headers, cookies, IPs, emails, phone numbers, tokens or user content. `includeMessage: false`
 *   (sms-bot) sends the error class only, never its message.
 * - fire-and-forget (5 s timeout), never throws. Silent without FAILURE_REPORTER_KEY, with FAILURE_REPORTER_DISABLED=1, NODE_ENV
 *   test/development, or under a test runner (node --test, vitest, jest) unless a sink is given.
 */
import { randomUUID } from 'node:crypto';

const DEFAULT_URL = 'https://app-failure-reporter.t-sushanth.workers.dev/v1/report';

/** Emails, bearer/basic credentials, key-like strings, phone numbers / long digit runs and query strings removed. */
export function redact(s) {
  return String(s ?? '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [redacted]')
    .replace(/\b(?:sk|pk|rk|whsec|afr|key|tok|AC|SK|SM|MM)[-_]?[A-Za-z0-9_-]{16,}/g, '[secret]')
    .replace(/[A-Za-z0-9+_-]{32,}={0,2}/g, '[token]')
    .replace(/\+?\d[\d ().-]{6,}\d/g, '[number]')
    .replace(/\?[^\s"']*/g, '?[query]');
}

/** "ErrorClass: first line" (redacted, <= 200 characters), or the class alone when includeMessage is false. */
export function errorLine(err, includeMessage = true) {
  const name = err instanceof Error && typeof err.name === 'string' && err.name ? err.name.slice(0, 40) : 'Error';
  if (!includeMessage) return name;
  const raw = err instanceof Error ? err.message : (err && typeof err === 'object' && typeof err.message === 'string' ? err.message : String(err ?? ''));
  const first = redact(String(raw).split('\n')[0]).trim();
  return first ? `${name}: ${first.length > 200 ? `${first.slice(0, 200)}...` : first}` : name;
}

/** Stack frames only (the "at ..." lines, no message), <= 4000 characters. */
export function stackFrames(err) {
  const s = err instanceof Error && typeof err.stack === 'string' ? err.stack : '';
  return s.split('\n').filter((l) => /^\s+at /.test(l))
    .map((l) => l.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]').replace(/\?[^\s)]*/g, ''))
    .join('\n').slice(0, 4000);
}

/** The matched Express route as a template (`/deploy/:subdomain`), or "(unmatched)". Never the URL. */
export function routeTemplate(req) {
  const p = req.route?.path;
  if (p === undefined || p === null) return '(unmatched)';
  const one = Array.isArray(p) ? p.map(String).join('|') : String(p);
  return `${req.baseUrl || ''}${one}` || '/';
}

const inTestRunner = (env) => !!(env.VITEST || env.JEST_WORKER_ID || env.NODE_TEST_CONTEXT);

export function createHttpErrors({ env = process.env, fetchImpl = globalThis.fetch, sink = null, includeMessage = true, bodyFor = null } = {}) {
  const url = env.FAILURE_REPORTER_URL || DEFAULT_URL;
  const key = env.FAILURE_REPORTER_KEY || '';
  const disabled = !key || env.FAILURE_REPORTER_DISABLED === '1' || env.NODE_ENV === 'test' || env.NODE_ENV === 'development' || inTestRunner(env);
  const version = env.FLY_IMAGE_REF || 'unknown';

  function post(body, timeoutMs) {
    const full = { platform: 'backend', version, ...body };
    if (sink) { try { sink(full); } catch { /* never throws */ } return Promise.resolve(); }
    if (disabled || typeof fetchImpl !== 'function') return Promise.resolve();
    return Promise.resolve().then(() => fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Report-Key': key },
      body: JSON.stringify(full),
      signal: AbortSignal.timeout(timeoutMs),
    })).then(() => {}, () => {});
  }

  function reportHttp({ method, flow, status, err, requestId }) {
    try {
      const what = err ? errorLine(err, includeMessage) : 'server error response';
      void post({ kind: 'backend_error', flow: `${method} ${flow}`, message: `HTTP ${status}: ${what}`, stack: err ? stackFrames(err) : '', context: { status: String(status), request_id: String(requestId || '') } }, 5000);
    } catch { /* reporting never affects a response */ }
  }

  /** First middleware: request id (Fly's when well formed), X-Request-Id on 5xx, request_id added to JSON 5xx bodies, ONE report per 5xx. */
  function track(req, res, next) {
    const h = req.headers['fly-request-id'];
    req.requestId = typeof h === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(h) ? h : randomUUID();
    const json = res.json.bind(res);
    res.json = (obj) => {
      if (res.statusCode >= 500 && obj && typeof obj === 'object' && !Array.isArray(obj) && obj.request_id === undefined) obj = { ...obj, request_id: req.requestId };
      return json(obj);
    };
    const writeHead = res.writeHead;
    res.writeHead = function (status, ...rest) {
      try { if (Number(status) >= 500 && !res.getHeader('X-Request-Id')) res.setHeader('X-Request-Id', req.requestId); } catch { /* headers already out */ }
      return writeHead.call(this, status, ...rest);
    };
    res.on('finish', () => {
      try {
        if (res.statusCode < 500 || res.locals.failureReported) return;
        res.locals.failureReported = true;
        reportHttp({ method: req.method, flow: routeTemplate(req), status: res.statusCode, err: res.locals.failureError || null, requestId: req.requestId });
      } catch { /* never */ }
    });
    next();
  }

  /** Last middleware. 4xx client errors (body parser) keep their status, without a report; anything else is a generic 500. */
  function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
    const s = Number(err?.status || err?.statusCode);
    const status = s >= 400 && s < 500 ? s : 500;
    if (status >= 500) res.locals.failureError = err instanceof Error ? err : new Error(String(err?.message ?? err));
    if (res.headersSent) {
      // the answer was already on its way: report now (finish may never fire) and drop the connection, like Express's default
      if (status >= 500 && !res.locals.failureReported) { res.locals.failureReported = true; reportHttp({ method: req.method, flow: routeTemplate(req), status: 500, err: res.locals.failureError, requestId: req.requestId }); }
      return res.destroy();
    }
    res.status(status);
    const custom = bodyFor?.(req, status);
    if (custom) return res.type(custom.type).send(custom.body);
    return res.json(status >= 500 ? { error: 'Internal server error' } : { error: status === 413 ? 'Request too large' : 'Bad request' });
  }

  /** Express 4 ignores a rejected promise from a handler: route it to next(err) so it answers 500 and is reported. Call before any route. */
  function wrapAsync(app) {
    const wrap = (fn) => {
      if (Array.isArray(fn)) return fn.map(wrap);
      if (typeof fn !== 'function' || fn.length >= 4 || fn.handle || fn.stack) return fn; // error handlers, routers and sub-apps untouched
      return function wrapped(req, res, next) {
        const r = fn.call(this, req, res, next);
        if (r && typeof r.then === 'function') r.then(undefined, (e) => next(e ?? new Error('handler rejected')));
        return r;
      };
    };
    for (const m of ['get', 'post', 'put', 'patch', 'delete', 'all', 'use']) {
      const orig = app[m].bind(app);
      app[m] = (...args) => (m === 'get' && args.length === 1 && typeof args[0] === 'string' ? orig(...args) : orig(...args.map(wrap)));
    }
    return app;
  }

  /** unhandledRejection -> backend_error (keeps serving); uncaughtException -> crash (2.5 s at most), then exit 1. */
  function installProcessHandlers({ exit = (c) => process.exit(c), log = console } = {}) {
    process.on('unhandledRejection', (e) => {
      try { log.error(`unhandledRejection: ${errorLine(e, false)}`); } catch { /* never */ }
      try { void post({ kind: 'backend_error', flow: 'process unhandledRejection', message: `unhandledRejection: ${errorLine(e, includeMessage)}`, stack: stackFrames(e), context: { status: 'none', source: 'process' } }, 5000); } catch { /* never */ }
    });
    process.on('uncaughtException', (e) => {
      try { log.error(`uncaughtException: ${errorLine(e, false)}`); } catch { /* never */ }
      let done;
      try { done = post({ kind: 'crash', flow: 'process uncaughtException', message: `uncaughtException: ${errorLine(e, includeMessage)}`, stack: stackFrames(e), context: {} }, 2500); } catch { done = Promise.resolve(); }
      done.finally(() => exit(1));
    });
  }

  return { track, errorHandler, wrapAsync, installProcessHandlers, reportHttp, post };
}
