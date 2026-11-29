import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRobots } from '../robots.js';
import { createCrawler, createHostPacer, USER_AGENT } from '../crawler.js';
import { fakeFetch, fakeClock, publicResolve, html } from './fakes.mjs';

test('robots: user-agent groups, longest match wins, Allow wins a tie, wildcards and end anchors', () => {
    const r = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.pdf$\n# comment\n\nUser-agent: vibebuildverify\nDisallow: /blocked\n');
    // our own group is used when it names us, so the "*" rules do not apply
    assert.equal(r.allowed('/blocked/x'), false); assert.equal(r.allowed('/private/x'), true);
    const star = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.pdf$');
    assert.equal(star.allowed('/private/x'), false); assert.equal(star.allowed('/private/open/page'), true);
    assert.equal(star.allowed('/a/b.pdf'), false); assert.equal(star.allowed('/a/b.pdf?x=1'), true); assert.equal(star.allowed('/contact'), true);
    assert.equal(parseRobots('User-agent: *\nDisallow: /').allowed('/contact'), false);
    assert.equal(parseRobots('User-agent: *\nDisallow:').allowed('/anything'), true);
    assert.equal(parseRobots('').allowed('/x'), true);
    assert.equal(parseRobots('User-agent: googlebot\nDisallow: /').allowed('/x'), true);              // someone else's group
    assert.equal(parseRobots('User-agent: v\nDisallow: /').allowed('/x'), true);                       // a prefix of our name is not our name
    assert.equal(parseRobots('User-agent: a\nUser-agent: *\nDisallow: /x').allowed('/x'), false);      // grouped agents
});

test('pacer: one request per host per second, concurrent callers queue, other hosts are independent', async () => {
    const clock = fakeClock(); const slept = [];
    const pacer = createHostPacer({ now: clock.now, sleep: async (ms) => { slept.push(ms); clock.advance(ms); } });
    await pacer.wait('a.test');                         // first: no wait
    await pacer.wait('a.test');                         // 1000 ms later
    await pacer.wait('b.test');                         // other host: no wait
    assert.deepEqual(slept, [1000]);
    const t0 = clock.now();
    await Promise.all([pacer.wait('c.test'), pacer.wait('c.test'), pacer.wait('c.test')]);
    assert.ok(clock.now() - t0 >= 2000, 'three simultaneous callers are spread over at least two seconds');
});

const site = (extra = {}, clock) => fakeFetch({ 'https://acme.example.com/robots.txt': { body: 'User-agent: *\nDisallow: /secret\n' }, 'https://acme.example.com/': { body: html('<a href="mailto:info@example.com">x</a>') }, 'https://acme.example.com/secret': { body: 'hidden' }, ...extra }, clock);

test('crawler: fetches a page after robots.txt, with an identifying User-Agent, never following redirects automatically', async () => {
    const f = site(); const clock = fakeClock();
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: createHostPacer({ now: clock.now, sleep: async (ms) => clock.advance(ms) }) });
    const r = await c.get('https://acme.example.com/');
    assert.equal(r.ok, true); assert.match(r.text, /info@example\.com/);
    assert.deepEqual(f.log.map((x) => x.url), ['https://acme.example.com/robots.txt', 'https://acme.example.com/']);
    for (const x of f.log) { assert.equal(x.init.redirect, 'manual'); assert.equal(x.init.headers['user-agent'], USER_AGENT); assert.equal(x.init.method, 'GET'); }
});

test('crawler: a path disallowed by robots.txt is not requested at all', async () => {
    const f = site(); const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: createHostPacer({ sleep: async () => {} }) });
    assert.deepEqual(await c.get('https://acme.example.com/secret'), { ok: false, reason: 'robots_disallowed' });
    assert.equal(f.log.some((x) => x.url.endsWith('/secret')), false);
});

test('crawler: robots.txt rules by outcome (404 allows, 5xx / 429 / redirect / network error do not crawl)', async () => {
    const run = async (robots) => { const f = fakeFetch({ 'https://acme.example.com/robots.txt': robots, 'https://acme.example.com/': { body: 'ok' } }); const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: createHostPacer({ sleep: async () => {} }) }); return { r: await c.get('https://acme.example.com/'), f }; };
    assert.equal((await run({ status: 404 })).r.ok, true);
    for (const robots of [{ status: 503 }, { status: 429 }, { status: 301, headers: { location: 'https://acme.example.com/other' } }, new Error('boom')]) {
        const { r, f } = await run(robots);
        assert.deepEqual(r, { ok: false, reason: 'robots_disallowed' });
        assert.equal(f.log.some((x) => x.url === 'https://acme.example.com/'), false);
    }
});

test('crawler: one request per second per host across robots.txt and pages', async () => {
    const clock = fakeClock(); const f = site({ 'https://acme.example.com/contact': { body: 'c' } }, clock);
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: createHostPacer({ now: clock.now, sleep: async (ms) => clock.advance(ms) }) });
    await c.get('https://acme.example.com/'); await c.get('https://acme.example.com/contact');
    const times = f.log.map((x) => x.at);
    assert.equal(f.log.length, 3);
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 1000, `gap ${i}: ${times[i] - times[i - 1]}`);
});

test('crawler SSRF: private, reserved and internal destinations are refused before any request', async () => {
    const f = fakeFetch({}); const c = createCrawler({ fetchImpl: f, resolve: async (h) => (h === 'rebind.test' ? ['10.0.0.5'] : ['203.0.113.10']), pacer: createHostPacer({ sleep: async () => {} }) });
    for (const u of ['https://127.0.0.1/', 'https://10.1.2.3/', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/', 'https://localhost/', 'https://db.internal/', 'https://rebind.test/', 'http://acme.example.com/', 'https://user:pw@acme.example.com/', 'https://acme.example.com:8443/', 'ftp://acme.example.com/', 'not a url']) {
        const r = await c.get(u);
        assert.equal(r.ok, false, u);
    }
    assert.equal(f.log.length, 0, 'no request was made for any of them');
});

test('crawler: redirects are followed by hand within the same site only, each hop re-checked, at most 3', async () => {
    const mk = (routes, resolve = publicResolve) => { const f = fakeFetch({ 'https://acme.example.com/robots.txt': { status: 404 }, ...routes }); return { f, c: createCrawler({ fetchImpl: f, resolve, pacer: createHostPacer({ sleep: async () => {} }) }) }; };
    let t = mk({ 'https://acme.example.com/old': { status: 301, headers: { location: '/new' } }, 'https://acme.example.com/new': { body: 'new page' } });
    assert.equal((await t.c.get('https://acme.example.com/old')).text, 'new page');
    t = mk({ 'https://acme.example.com/old': { status: 302, headers: { location: 'https://other.test/' } }, 'https://other.test/': { body: 'x' } });
    assert.deepEqual(await t.c.get('https://acme.example.com/old'), { ok: false, reason: 'cross_site_redirect' });
    assert.equal(t.f.log.some((x) => x.url.startsWith('https://other.test')), false);
    t = mk({ 'https://acme.example.com/old': { status: 302, headers: { location: 'https://169.254.169.254/' } } });
    assert.equal((await t.c.get('https://acme.example.com/old')).ok, false);
    t = mk({ 'https://acme.example.com/a': { status: 302, headers: { location: '/b' } }, 'https://acme.example.com/b': { status: 302, headers: { location: '/c' } }, 'https://acme.example.com/c': { status: 302, headers: { location: '/d' } }, 'https://acme.example.com/d': { status: 302, headers: { location: '/e' } }, 'https://acme.example.com/e': { body: 'too far' } });
    assert.deepEqual(await t.c.get('https://acme.example.com/a'), { ok: false, reason: 'redirect_blocked' });
});

test('crawler: non-text content, error statuses, oversize bodies and network errors are handled without throwing', async () => {
    const f = fakeFetch({ 'https://acme.example.com/robots.txt': { status: 404 }, 'https://acme.example.com/img': { body: 'x', headers: { 'content-type': 'image/png' } }, 'https://acme.example.com/gone': { status: 410 }, 'https://acme.example.com/big': { body: 'a'.repeat(500_000) }, 'https://acme.example.com/err': new Error('reset') });
    const c = createCrawler({ fetchImpl: f, resolve: publicResolve, pacer: createHostPacer({ sleep: async () => {} }) });
    assert.deepEqual(await c.get('https://acme.example.com/img'), { ok: false, reason: 'not_text' });
    assert.deepEqual(await c.get('https://acme.example.com/gone'), { ok: false, reason: 'http_410' });
    assert.deepEqual(await c.get('https://acme.example.com/err'), { ok: false, reason: 'fetch_failed' });
    const big = await c.get('https://acme.example.com/big'); assert.equal(big.ok, true); assert.equal(big.text.length, 400_000);
    assert.throws(() => createCrawler({}), /fetchImpl/);
});
