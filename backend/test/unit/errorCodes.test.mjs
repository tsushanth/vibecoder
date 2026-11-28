import test from 'node:test';
import assert from 'node:assert/strict';
import { codeFor, errorCodes, ERROR_CODES } from '../../lib/errorCodes.js';

test('the messages the pilot found shown in English to non-English users all get a code', () => {
    const cases = [
        [429, "You have reached today's fair-use limit, try again tomorrow.", 'fair_use_limit'],
        [429, 'You have reached the fair-use limit of 20 tweaks on this project. Start a new project to keep building.', 'fair_use_limit'],
        [429, 'Rate limit exceeded. Try again in an hour.', 'rate_limited'],
        [429, 'Too many plan requests. Try again later.', 'rate_limited'],
        [400, 'Description must be under 2000 characters', 'prompt_too_long'],
        [400, 'prompt must be under 1000 characters', 'prompt_too_long'],
        [400, 'Please describe your app idea in plain language instead of pasting code.', 'prompt_looks_like_code'],
        [400, 'Please describe your app idea in your own words instead of pasting URLs.', 'prompt_has_url'],
        [504, 'Project generation timed out. Try a simpler idea.', 'build_timeout'],
        [500, 'Could not start your build. Please try again.', 'build_failed'],
        [500, 'Failed to generate project. Please try again.', 'build_failed'],
        [503, 'Planning is temporarily unavailable. You can still build directly.', 'plan_unavailable'],
        [503, 'Planning is temporarily unavailable', 'plan_unavailable'],
        [401, 'Sign in again to start a build.', 'auth_required'],
        [500, 'Failed to fetch projects', 'server_error'],
    ];
    for (const [status, message, code] of cases) assert.equal(codeFor(status, message), code, message);
});

test('unknown messages fall back to the status, never to no code on an error', () => {
    assert.equal(codeFor(429, 'something new'), 'rate_limited');
    assert.equal(codeFor(504, 'x'), 'build_timeout');
    assert.equal(codeFor(502, 'x'), 'server_error');
    assert.equal(codeFor(404, 'Project not found'), 'not_found');
    assert.equal(codeFor(400, 'userId is required'), 'invalid_request');
    assert.equal(codeFor(403, 'Forbidden'), 'forbidden');
});

test('every code is in the closed list the app translates', () => {
    for (const c of ['fair_use_limit', 'rate_limited', 'prompt_too_long', 'prompt_looks_like_code', 'prompt_has_url', 'build_timeout', 'build_failed', 'plan_unavailable', 'auth_required', 'server_error', 'not_found', 'forbidden', 'invalid_request']) assert.ok(ERROR_CODES.includes(c), c);
});

const run = (status, body) => {
    const sent = [];
    const res = { statusCode: status, json(b) { sent.push(b); return this; } };
    errorCodes()({}, res, () => {});
    res.json(body);
    return sent[0];
};

test('middleware adds a code to error bodies and changes nothing else', () => {
    assert.deepEqual(run(429, { error: 'Rate limit exceeded. Try again in an hour.' }), { error: 'Rate limit exceeded. Try again in an hour.', code: 'rate_limited' });
    assert.deepEqual(run(200, { success: true }), { success: true });
    assert.deepEqual(run(500, { error: 'x', code: 'mine' }), { error: 'x', code: 'mine' }); // an explicit code wins (fair use sends its own)
    assert.deepEqual(run(400, { error: 'Description must be under 2000 characters', limit: 2000 }), { error: 'Description must be under 2000 characters', limit: 2000, code: 'prompt_too_long' });
    assert.equal(run(500, 'text'), 'text');
    assert.equal(run(500, null), null);
    assert.deepEqual(run(500, { error: { nested: true } }), { error: { nested: true } });
    assert.deepEqual(run(500, [1, 2]), [1, 2]);
});

test('middleware leaves res.json working for the original caller (returns res for chaining)', () => {
    const res = { statusCode: 400, json() { return this; } };
    errorCodes()({}, res, () => {});
    assert.equal(res.json({ error: 'x' }), res);
});
