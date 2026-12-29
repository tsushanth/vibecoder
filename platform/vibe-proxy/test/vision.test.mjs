import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createVision, VISION_DAILY_MICROS, VISION_GUARD } from '../vision.js';
import { createLimiter, memoryStore } from '../limits.js';
import { createMeter } from '../meter.js';
import { createRefusalGate, ACCOUNT_REFUSAL_MS } from '../refusal.js';

const KEY = 'sk-or-v1-FAKEVISIONKEYFORTESTS0123456789';
const PLANT = fs.readFileSync(fileURLToPath(new URL('./fixtures/plant.jpg', import.meta.url)));
const MARK = 'GPSLatitude-SECRET-PLACE-37.7749';
// The fixture with a camera block (APP1 Exif) and a comment that carry a place, inserted right after the start of the picture.
function withMetadata(jpeg) {
    const exifBody = Buffer.concat([Buffer.from('Exif\0\0'), Buffer.from('MM\0*\0\0\0\x08\0\0', 'latin1'), Buffer.from(MARK)]);
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(exifBody.length + 2) >> 8, (exifBody.length + 2) & 255]), exifBody]);
    const com = Buffer.concat([Buffer.from([0xff, 0xfe, 0, MARK.length + 2]), Buffer.from(MARK)]);
    return Buffer.concat([jpeg.subarray(0, 2), app1, com, jpeg.subarray(2), Buffer.from(`trailing ${MARK}`)]);
}
const dataUrl = (buf, mime = 'image/jpeg') => `data:${mime};base64,${buf.toString('base64')}`;
const PHOTO = dataUrl(withMetadata(PLANT));

function rig(o = {}) {
    let t = Date.UTC(2026, 11, 22, 12, 0, 10);
    const now = () => t;
    const store = o.store || memoryStore({ now });
    const appLimiter = createLimiter({ store, now, perIpPerMin: 1000, perAppPerMin: 1000, dailyCalls: 100000, dailySpendMicros: o.appCap ?? 1_000_000 });
    const spends = [];
    const aiLimiter = { check: (a) => appLimiter.check(a), recordSpend: async (a) => { spends.push(a); return appLimiter.recordSpend(a); } };
    const events = []; const logs = []; const calls = [];
    const meter = createMeter({ sink: async (e) => { events.push(e); }, now });
    const reply = o.reply ?? { choices: [{ message: { content: 'A pothos (Epipremnum aureum).' } }], usage: { prompt_tokens: 900, completion_tokens: 12, cost: 0.0003 } };
    const fetchImpl = o.fetchImpl || (async (url, init) => {
        calls.push({ url: String(url), init, body: JSON.parse(init.body) });
        if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
        return new Response(JSON.stringify(reply), { status: o.status || 200, headers: { 'content-type': 'application/json' } });
    });
    const auth = o.auth === null ? null : (o.auth || { verifySession: async ({ appId, token }) => (token === 'good' && appId === 'app1' ? { ok: true, user: { id: 'u1' } } : token === 'good2' ? { ok: true, user: { id: 'u2' } } : { ok: false }) });
    const vision = createVision({ enabled: o.enabled ?? true, onlyApps: o.onlyApps ?? null, apiKey: o.apiKey === undefined ? KEY : o.apiKey, store, auth, aiLimiter, meter, fetchImpl, log: (l) => logs.push(l), now, config: o.config || {}, refusals: o.refusals });
    const run = (req = { image: PHOTO, prompt: 'What plant is this?' }, bearer = 'good', appId = 'app1') => vision.handle({ req, appId, ip: '1.1.1.1', bearer });
    return { run, vision, calls, events, logs, spends, store, tick: (ms) => { t += ms; } };
}
const parse = (r) => JSON.parse(r.body);

test('the default hard cap is $2 a day (owner 2026-12-29)', () => {
    assert.equal(VISION_DAILY_MICROS, 2_000_000);
});

test('internal list: an app not on it sees the feature as off; an app on it is served', async () => {
    const s = rig({ onlyApps: ['app1'] });
    const other = await s.run(undefined, 'good2', 'app2');
    assert.equal(other.status, 503);
    assert.equal(parse(other).error, 'vision_unavailable');
    assert.equal(s.calls.length, 0);
    assert.equal((await s.vision.stats()).calls, 0);
    const ok = await s.run();
    assert.equal(ok.status, 200);
    assert.equal(s.calls.length, 1);
    assert.equal((await s.vision.stats()).onlyApps, 1);
});

test('an empty internal list means every app', async () => {
    const s = rig({ onlyApps: [] });
    assert.equal((await s.run(undefined, 'good2', 'app2')).status, 200);
    assert.equal((await s.vision.stats()).onlyApps, null);
});

test('off: 503 vision_unavailable, nothing sent, nothing counted', async () => {
    const s = rig({ enabled: false });
    const r = await s.run();
    assert.equal(r.status, 503);
    assert.equal(parse(r).error, 'vision_unavailable');
    assert.equal(s.calls.length, 0);
    assert.equal((await s.vision.stats()).calls, 0);
});

test('on without its own key: 503, never calls the provider', async () => {
    const s = rig({ apiKey: null });
    const r = await s.run();
    assert.equal(r.status, 503);
    assert.equal(s.calls.length, 0);
});

test('only a signed-in end user of the app: no session is 401 and counted as a reject', async () => {
    const s = rig();
    for (const bearer of [null, 'bad']) {
        const r = await s.run(undefined, bearer);
        assert.equal(r.status, 401);
        assert.equal(parse(r).error, 'unauthorized');
    }
    assert.equal(s.calls.length, 0);
    const st = await s.vision.stats();
    assert.equal(st.rejects, 2);
    assert.equal(st.detail.reject_unauthorized, 2);
});

test('a session for another app is refused', async () => {
    const s = rig();
    const r = await s.run(undefined, 'good', 'app2'); // the fake session service only knows "good" for app1
    assert.equal(r.status, 401);
});

test('a broken sign-in service gives 503, never a crash', async () => {
    const s = rig({ auth: { verifySession: async () => { throw new Error('db down'); } } });
    const r = await s.run();
    assert.equal(r.status, 503);
    assert.equal((await s.vision.stats()).failures, 1);
});

test('camera metadata, comments and trailing data are removed before the photo leaves the server', async () => {
    const s = rig();
    assert.ok(Buffer.from(PHOTO.split(',')[1], 'base64').includes(MARK), 'the fixture carries the place');
    const r = await s.run();
    assert.equal(r.status, 200);
    const sent = s.calls[0].body.messages.at(-1).content.find((c) => c.type === 'image_url').image_url.url;
    assert.match(sent, /^data:image\/jpeg;base64,/);
    const bytes = Buffer.from(sent.split(',')[1], 'base64');
    assert.ok(!bytes.includes(MARK), 'no metadata reaches the provider');
    assert.equal(bytes[0], 0xff); assert.equal(bytes[1], 0xd8);
    assert.ok(bytes.length <= PLANT.length + 64);
});

test('pictures over 1 MB are refused with 413', async () => {
    const s = rig();
    const big = Buffer.concat([PLANT.subarray(0, PLANT.length - 2), Buffer.alloc(1024 * 1024), Buffer.from([0xff, 0xd9])]);
    const r = await s.run({ image: dataUrl(big), prompt: 'x' });
    assert.equal(r.status, 413);
    assert.equal(parse(r).error, 'image_too_large');
    assert.equal(s.calls.length, 0);
});

test('GIF, HEIC, SVG and non-pictures are refused with 415', async () => {
    const s = rig();
    const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)]);
    for (const image of [dataUrl(gif, 'image/gif'), gif.toString('base64'), 'data:image/heic;base64,AAAA', 'data:image/svg+xml;base64,PHN2Zz4=', Buffer.from('hello world, not a picture').toString('base64')]) {
        const r = await s.run({ image, prompt: 'x' });
        assert.equal(r.status, 415, image.slice(0, 30));
        assert.equal(parse(r).error, 'image_unsupported');
    }
    assert.equal(s.calls.length, 0);
});

test('bad requests: missing or long prompt, missing image', async () => {
    const s = rig();
    for (const req of [{ image: PHOTO }, { image: PHOTO, prompt: '' }, { image: PHOTO, prompt: 'x'.repeat(2001) }, { prompt: 'x' }, { image: PHOTO, prompt: 'x', system: 5 }, null]) {
        const r = await s.run(req);
        assert.equal(r.status, 400);
    }
});

test('sends the platform guard first, then the app instructions, with capped tokens and the fixed model', async () => {
    const s = rig();
    await s.run({ image: PHOTO, prompt: 'Read this receipt', system: 'Return the total', maxTokens: 99999, model: 'some/expensive-model' });
    const b = s.calls[0].body;
    assert.equal(s.calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(new Headers(s.calls[0].init.headers).get('authorization'), `Bearer ${KEY}`);
    assert.equal(b.model, 'openai/gpt-5.6-luna');
    assert.equal(b.max_tokens, 600);
    assert.deepEqual(b.messages[0], { role: 'system', content: VISION_GUARD });
    assert.deepEqual(b.messages[1], { role: 'system', content: 'Return the total' });
    assert.equal(b.messages[2].content[0].text, 'Read this receipt');
});

test('the answer carries only text and token counts; the log has no photo, question, answer or key', async () => {
    const s = rig();
    const r = await s.run({ image: PHOTO, prompt: 'PRIVATE QUESTION' });
    assert.deepEqual(parse(r), { text: 'A pothos (Epipremnum aureum).', usage: { promptTokens: 900, completionTokens: 12 } });
    const all = s.logs.join('\n') + JSON.stringify(s.events);
    for (const needle of ['PRIVATE QUESTION', 'pothos', KEY, PHOTO.slice(30, 60)]) assert.ok(!all.includes(needle), needle);
    assert.equal(s.events[0].connector, 'vision');
    assert.equal(s.events[0].outcome, 'ok');
});

test('spend is booked to the app AI limits and the vision total', async () => {
    const s = rig();
    await s.run();
    assert.deepEqual(s.spends, [{ appId: 'app1', micros: 300 }]);
    const st = await s.vision.stats();
    assert.equal(st.spendMicros, 300);
    assert.equal(st.calls, 1);
    assert.equal(st.ok, 1);
});

test('per-user limit: 5 a minute, then 429; another person still gets through', async () => {
    const s = rig();
    for (let i = 0; i < 5; i++) assert.equal((await s.run()).status, 200);
    const r = await s.run();
    assert.equal(r.status, 429);
    assert.equal(parse(r).error, 'rate_limited_user');
    assert.ok(Number(r.headers['retry-after']) > 0);
    assert.equal((await s.run(undefined, 'good2')).status, 200);
    assert.equal((await s.vision.stats()).capHits, 1);
});

test('per-user daily limit and per-app daily limit', async () => {
    const s = rig({ config: { perUserPerDay: 2, perAppPerDay: 3, perUserPerMin: 100 } });
    assert.equal((await s.run()).status, 200);
    assert.equal((await s.run()).status, 200);
    let r = await s.run();
    assert.equal(r.status, 429); assert.equal(parse(r).reason, 'user_daily'); assert.equal(parse(r).error, 'vision_limit_reached');
    assert.equal((await s.run(undefined, 'good2')).status, 200);
    r = await s.run(undefined, 'good2');
    assert.equal(r.status, 429); assert.equal(parse(r).reason, 'app_daily');
});

test('the app AI money cap applies to photo questions too', async () => {
    const s = rig({ appCap: 300 });
    assert.equal((await s.run()).status, 200);
    const r = await s.run();
    assert.equal(r.status, 429);
    assert.equal(parse(r).error, 'vision_limit_reached');
    assert.equal(parse(r).reason, 'spend_cap');
});

test('hard daily cap: parallel calls cannot overshoot it, and it resets the next UTC day', async () => {
    // cap 10,000 micros, 4,000 reserved per call: at most 2 may run at once
    const s = rig({ delayMs: 30, config: { dailyMicros: 10_000, reserveMicros: 4000, perUserPerMin: 100, maxInflight: 100 }, reply: { choices: [{ message: { content: 'ok' } }], usage: { cost: 0.004 } } });
    const rs = await Promise.all(Array.from({ length: 6 }, () => s.run()));
    const ok = rs.filter((r) => r.status === 200).length;
    assert.equal(ok, 2);
    assert.ok(rs.filter((r) => r.status === 429).every((r) => parse(r).reason === 'vision_daily_cap'));
    const st = await s.vision.stats();
    assert.ok(st.spendMicros <= 10_000, `spent ${st.spendMicros}`);
    assert.equal(st.detail.cap_vision_daily_cap, 4);
    s.tick(86_400_000);
    assert.equal((await s.run()).status, 200);
});

test('the cap cannot be raised above $5 a day by configuration', async () => {
    const s = rig({ config: { dailyMicros: 999_000_000 } });
    assert.equal((await s.vision.stats()).dailyCapMicros, 5_000_000);
});

test('too many at once on one machine: 503 busy, reservation given back', async () => {
    const s = rig({ delayMs: 40, config: { maxInflight: 1, perUserPerMin: 100 } });
    const [a, b] = await Promise.all([s.run(), s.run()]);
    assert.deepEqual([a.status, b.status].sort(), [200, 503]);
    assert.equal((await s.vision.stats()).spendMicros, 300);
});

test('provider failures give a clear error and never throw', async () => {
    for (const [o, status, error] of [
        [{ status: 500 }, 502, 'upstream_error'],
        [{ status: 402 }, 502, 'upstream_error'],
        [{ fetchImpl: async () => { throw new TypeError('network'); } }, 502, 'upstream_error'],
        [{ fetchImpl: async () => { const e = new Error('t'); e.name = 'AbortError'; throw e; } }, 504, 'upstream_timeout'],
        [{ reply: { choices: [{ message: { content: '' } }] } }, 502, 'empty_reply'],
        [{ fetchImpl: async () => new Response('not json', { status: 200 }) }, 502, 'upstream_error'],
    ]) {
        const s = rig(o);
        const r = await s.run();
        assert.equal(r.status, status);
        assert.equal(parse(r).error, error);
        assert.equal((await s.vision.stats()).failures, 1);
    }
});

test('a broken limiter store refuses the call (fails closed) with 503', async () => {
    const broken = { incr: async () => { throw new Error('down'); }, get: async () => { throw new Error('down'); }, add: async () => { throw new Error('down'); }, set: async () => {} };
    const s = rig({ store: broken });
    const r = await s.run();
    assert.equal(r.status, 503);
    assert.equal(s.calls.length, 0);
});

const TOS = '{"error":{"message":"The request is prohibited due to a violation of provider Terms Of Service.","code":403,"metadata":{"provider_name":null}}}';
test('account refusal of luna: the photo goes to Claude Haiku 5.5 (takes pictures) on the same key, luna is skipped for an hour, then retried', async () => {
    let t = 0; const gate = createRefusalGate({ now: () => t });
    let refuse = true; const seen = [];
    const fetchImpl = async (url, init) => {
        const b = JSON.parse(init.body); seen.push(b.model);
        if (refuse && b.model.startsWith('openai/')) return new Response(TOS, { status: 403 });
        assert.equal(b.messages.at(-1).content[1].type, 'image_url', 'the picture is sent to the fallback too');
        return new Response(JSON.stringify({ choices: [{ message: { content: 'A pothos.' } }], usage: { prompt_tokens: 900, completion_tokens: 5, cost: 0.0001 } }), { status: 200 });
    };
    const s = rig({ fetchImpl, refusals: gate });
    let r = await s.run();
    assert.equal(r.status, 200);
    assert.deepEqual(seen, ['openai/gpt-5.6-luna', 'anthropic/claude-haiku-5.5']);
    const served = s.logs.map((l) => JSON.parse(l)).find((l) => l.event === 'ai_served');
    assert.deepEqual([served.model, served.fallback, served.costMicros], ['anthropic/claude-haiku-5.5', true, 100]);
    seen.length = 0; t += 60_000; s.tick(60_000);
    r = await s.run();
    assert.equal(r.status, 200);
    assert.deepEqual(seen, ['anthropic/claude-haiku-5.5'], 'no repeated 403 within the hour');
    seen.length = 0; t += ACCOUNT_REFUSAL_MS; refuse = false;
    s.tick(60_000);
    r = await s.run();
    assert.equal(r.status, 200);
    assert.deepEqual(seen, ['openai/gpt-5.6-luna'], 'back on luna after the hour');
});

test('a 403 that is not an account refusal still fails at once and books nothing', async () => {
    const gate = createRefusalGate();
    const s = rig({ status: 403, reply: { error: { message: 'Key limit exceeded' } }, refusals: gate });
    const r = await s.run();
    assert.equal(r.status, 502);
    assert.equal(s.calls.length, 1);
    assert.equal(s.spends.length, 0);
});
