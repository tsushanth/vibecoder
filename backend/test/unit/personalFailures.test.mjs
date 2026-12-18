process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersonalFailures } from '../../lib/personalFailures.js';
import { _setSink, reportRouteError, reportBackendError } from '../../lib/failureReporter.js';

Object.assign(process.env, { SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_ANON_KEY: 'test-anon-key' }); // the database module wants them at import
const { createUserRowEnsurer } = await import('../../lib/ensureUserRow.js');

const U = '7b0c0000-1111-4222-8333-444444444444';
const make = (on = true) => { const sent = []; return { sent, p: createPersonalFailures({ report: (r) => sent.push(r), sendRef: () => on }) }; };

test('refused and failed builds are one flow with the cause; a finished build ends it', () => {
    const { p, sent } = make();
    p.fromEvent('build_refused', { userId: U, props: { reason: 'daily_limit', build_kind: 'new', status: 429 } });
    p.fromEvent('build_failed', { userId: U, props: { error_code: 'TIMEOUT_STUCK', build_kind: 'retry' } });
    p.fromEvent('build_ready', { userId: U, props: { build_kind: 'new' } });
    assert.deepEqual(sent.map((s) => [s.kind, s.flow, s.message, s.userRef]), [
        ['refusal', 'build', 'BUILD_REFUSED daily_limit', U], ['refusal', 'build', 'BUILD_FAILED TIMEOUT_STUCK', U], ['recovered', 'build', 'worked after failing', U]]);
});
test('a change is its own flow, also when it is refused; other events say nothing; nobody signed in says nothing', () => {
    const { p, sent } = make();
    p.fromEvent('tweak_failed', { userId: U, props: { error_code: 'WORKER_ERROR' } });
    p.fromEvent('build_refused', { userId: U, props: { reason: 'invalid_request', build_kind: 'tweak', status: 400 } });
    p.fromEvent('app_open', { userId: U }); p.fromEvent('build_failed', { userId: '', props: {} }); p.fromEvent('build_failed', undefined);
    assert.deepEqual(sent.map((s) => s.flow), ['change', 'change']);
});
test('switched off (default): refusals are counted without an account, recoveries are not sent', () => {
    const { p, sent } = make(false);
    p.fromEvent('tweak_failed', { userId: U, props: {} }); p.fromEvent('tweak_ready', { userId: U, props: {} });
    assert.equal(sent.length, 1); assert.ok(!JSON.stringify(sent).includes(U));
});
test('server errors carry the account only when switched on', () => {
    const got = []; _setSink((r) => got.push(r));
    try {
        reportRouteError('POST', '/api/projects/generate', 500, U);
        process.env.REPORT_USER_REF = '1';
        reportRouteError('POST', '/api/projects/generate', 500, U);
        reportBackendError({ method: 'POST', path: '/x', authUserId: U }, new Error('x'), 500);
    } finally { delete process.env.REPORT_USER_REF; _setSink(null); }
    assert.deepEqual(got.map((g) => g.user), [undefined, { ref: U }, { ref: U }]);
});
test('the caller of a write request is the verified one, not the one named in the body', async () => {
    const client = { from: () => ({ upsert: () => ({ select: async () => ({ data: [], error: null }) }) }) };
    const req = { method: 'POST', path: '/api/projects/generate', body: { userId: 'someone-else' } };
    await createUserRowEnsurer({ client, verify: async () => ({ id: U }) })(req);
    assert.equal(req.authUserId, U);
    const anon = { body: { userId: 'someone-else' } };
    await createUserRowEnsurer({ client, verify: async () => null })(anon);
    assert.equal(anon.authUserId, undefined);
});
