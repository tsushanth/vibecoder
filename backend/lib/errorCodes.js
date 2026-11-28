// A short machine code on every API error body, so the apps can show the message in the person's own language instead of the
// English text the server wrote (pilot 2026-11-28: the fair-use limit, "Rate limit exceeded", the pasted-code and URL refusals and
// "Description must be under 2000 characters" reached non-English users verbatim). The codes are a closed list; the Android app
// maps each to a translated string and shows a generic translated message for any code it does not know.
export const ERROR_CODES = ['fair_use_limit', 'rate_limited', 'prompt_too_long', 'prompt_looks_like_code', 'prompt_has_url', 'build_timeout', 'build_failed', 'plan_unavailable', 'auth_required', 'server_error', 'not_found', 'forbidden', 'invalid_request'];

// Order matters: the first matching message wins. These are the English texts the routes send today.
const BY_MESSAGE = [
    [/fair-use limit/i, 'fair_use_limit'],
    [/rate limit exceeded|too many .*requests|limit for now/i, 'rate_limited'],
    [/must be under \d+ characters/i, 'prompt_too_long'],
    [/instead of pasting code/i, 'prompt_looks_like_code'],
    [/instead of pasting urls/i, 'prompt_has_url'],
    [/timed out|timeout/i, 'build_timeout'],
    [/planning is temporarily unavailable/i, 'plan_unavailable'],
    [/sign in again|please sign in/i, 'auth_required'],
    [/could not start your build|failed to generate|build failed|server error|build server/i, 'build_failed'],
];
const BY_STATUS = { 400: 'invalid_request', 401: 'auth_required', 403: 'forbidden', 404: 'not_found', 408: 'build_timeout', 429: 'rate_limited', 504: 'build_timeout' };

export function codeFor(status, message) {
    const text = String(message ?? '');
    for (const [re, code] of BY_MESSAGE) if (re.test(text)) return code;
    return BY_STATUS[status] || (status >= 500 ? 'server_error' : 'invalid_request');
}

/** Express middleware: error bodies sent with res.json get a `code` unless the route already set one. */
export function errorCodes() {
    return (_req, res, next) => {
        const json = res.json.bind(res);
        res.json = (body) => {
            if (res.statusCode >= 400 && body && typeof body === 'object' && !Array.isArray(body) && typeof body.error === 'string' && body.code === undefined) {
                return json({ ...body, code: codeFor(res.statusCode, body.error) });
            }
            return json(body);
        };
        next();
    };
}
