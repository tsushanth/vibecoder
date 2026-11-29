import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedUserId } from '../../lib/verifiedUser.js';

const req = (authorization) => ({ headers: authorization === undefined ? {} : { authorization } });
const client = (impl) => ({ auth: { getUser: impl } });

test('returns the verified user id for a valid bearer token and passes the token to Supabase unchanged', async () => {
    let seen;
    const id = await verifiedUserId(req('Bearer abc.def.ghi'), client(async (t) => { seen = t; return { data: { user: { id: 'user-1' } }, error: null }; }));
    assert.equal(id, 'user-1'); assert.equal(seen, 'abc.def.ghi');
});

test('no Authorization header, a wrong scheme, an empty token or an overlong token is null and never calls Supabase', async () => {
    let calls = 0; const c = client(async () => { calls++; return { data: { user: { id: 'x' } }, error: null }; });
    for (const h of [undefined, '', 'Basic abc', 'Bearer', 'Bearer ', 'bearer abc', 'Bearer ' + 'a'.repeat(5000)]) assert.equal(await verifiedUserId(req(h), c), null, String(h).slice(0, 20));
    assert.equal(calls, 0);
});

test('an error from Supabase, a thrown error, or a missing or non-string user id is null', async () => {
    assert.equal(await verifiedUserId(req('Bearer t'), client(async () => ({ data: { user: null }, error: { message: 'bad jwt' } }))), null);
    assert.equal(await verifiedUserId(req('Bearer t'), client(async () => { throw new Error('network'); })), null);
    assert.equal(await verifiedUserId(req('Bearer t'), client(async () => ({ data: { user: {} }, error: null }))), null);
    assert.equal(await verifiedUserId(req('Bearer t'), client(async () => ({ data: { user: { id: 42 } }, error: null }))), null);
    assert.equal(await verifiedUserId(req('Bearer t'), client(async () => ({ data: null, error: null }))), null);
});

test('a client without auth.getUser (misconfiguration) is null, not a crash', async () => {
    assert.equal(await verifiedUserId(req('Bearer t'), {}), null);
    assert.equal(await verifiedUserId(req('Bearer t'), undefined), null);
});

test('the user id comes only from the verified token: a userId in the body or query is ignored', async () => {
    const r = { headers: { authorization: 'Bearer t' }, body: { userId: 'attacker' }, query: { userId: 'attacker' } };
    assert.equal(await verifiedUserId(r, client(async () => ({ data: { user: { id: 'real-user' } }, error: null }))), 'real-user');
});

// ---------- states, audience and the short cache ----------
const { lookupUser, claimsAcceptable, tokenClaims, _clearAuthCache } = await import('../../lib/verifiedUser.js');
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

test('lookupUser tells "not signed in" from "refused" from "could not ask"', async () => {
    assert.equal((await lookupUser(req(undefined), client(async () => ({}))) ).state, 'none');
    assert.equal((await lookupUser(req('Bearer t'), client(async () => ({ data: { user: null }, error: { status: 401, message: 'bad jwt' } })))).state, 'invalid');
    assert.equal((await lookupUser(req('Bearer t'), client(async () => ({ data: { user: null }, error: { status: 503, message: 'down' } })))).state, 'unavailable');
    assert.equal((await lookupUser(req('Bearer t'), client(async () => ({ data: { user: null }, error: { name: 'AuthRetryableFetchError', status: 0 } })))).state, 'unavailable');
    assert.equal((await lookupUser(req('Bearer t'), client(async () => { throw new Error('network'); }))).state, 'unavailable');
    for (const status of [429, 408]) assert.equal((await lookupUser(req('Bearer t'), client(async () => ({ data: { user: null }, error: { status, message: 'slow down' } })))).state, 'unavailable', String(status));
    assert.equal((await lookupUser(req('Bearer t'), client(async () => ({ data: { user: null }, error: { status: 403, message: 'forbidden' } })))).state, 'invalid');
    assert.equal((await lookupUser(req('Bearer t'), client(async () => ({ data: { user: { id: 'u' } }, error: null })))).state, 'ok');
});

test('audience and issuer: a token issued for another audience or another project is refused even when Supabase vouches for it', async () => {
    const env = { SUPABASE_URL: 'https://abc.supabase.co' };
    assert.equal(claimsAcceptable({ aud: 'authenticated', iss: 'https://abc.supabase.co/auth/v1' }, env), true);
    assert.equal(claimsAcceptable({ aud: ['authenticated'], iss: 'https://abc.supabase.co/auth/v1' }, env), true);
    assert.equal(claimsAcceptable({ aud: 'service_role', iss: 'https://abc.supabase.co/auth/v1' }, env), false);
    assert.equal(claimsAcceptable({ aud: 'authenticated', iss: 'https://other.supabase.co/auth/v1' }, env), false);
    assert.equal(claimsAcceptable(null, env), true);                       // not a JWT: nothing to check beyond Supabase's own verdict
    assert.equal(claimsAcceptable({ aud: 'authenticated' }, {}), true);   // no SUPABASE_URL to compare against
    const c = client(async () => ({ data: { user: { id: 'u' } }, error: null }));
    const t = jwt({ aud: 'authenticated', iss: 'https://other.supabase.co/auth/v1' });
    assert.equal((await lookupUser(req(`Bearer ${t}`), c, env)).state, 'invalid');
    assert.deepEqual(tokenClaims(t).aud, 'authenticated'); assert.equal(tokenClaims('not-a-jwt'), null);
});

test('the default client caches a valid token briefly (a refused one has its own test below)', async () => {
    const { supabase } = await import('../../config/database.js');
    _clearAuthCache();
    let calls = 0; const orig = supabase.auth.getUser;
    supabase.auth.getUser = async (t) => { calls++; return t === 'good-token' ? { data: { user: { id: 'u1' } }, error: null } : { data: { user: null }, error: { status: 401 } }; };
    try {
        for (let i = 0; i < 4; i++) assert.equal((await lookupUser(req('Bearer good-token'))).state, 'ok');
        assert.equal(calls, 1);
        for (let i = 0; i < 3; i++) assert.equal((await lookupUser(req('Bearer bad-token'))).state, 'invalid');
        assert.equal(calls, 2);
    } finally { supabase.auth.getUser = orig; _clearAuthCache(); }
});

test('the default client remembers a refused token for a few seconds (junk tokens cost one lookup), but never a failed lookup', async () => {
    const { supabase } = await import('../../config/database.js');
    _clearAuthCache();
    let calls = 0; const orig = supabase.auth.getUser;
    let mode = 'refuse';
    supabase.auth.getUser = async () => { calls++; return mode === 'refuse' ? { data: { user: null }, error: { status: 401 } } : mode === 'down' ? { data: { user: null }, error: { status: 503 } } : { data: { user: { id: 'u1' } }, error: null }; };
    try {
        for (let i = 0; i < 5; i++) assert.equal((await lookupUser(req('Bearer junk-token'))).state, 'invalid');
        assert.equal(calls, 1);
        _clearAuthCache(); calls = 0; mode = 'down';
        for (let i = 0; i < 3; i++) assert.equal((await lookupUser(req('Bearer slow-token'))).state, 'unavailable');
        assert.equal(calls, 3, 'an outage is not remembered');
    } finally { supabase.auth.getUser = orig; _clearAuthCache(); }
});
