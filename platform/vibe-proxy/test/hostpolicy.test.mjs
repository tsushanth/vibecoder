import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedHostEntry, isConnectorBlocked, BLOCKED_KEYLESS_HOSTS, BLOCKED_MESSAGE } from '../hostpolicy.js';
import { handleProxy } from '../proxy.js';
import { BUILTIN_CONNECTORS, resolveManifest } from '../builtins.js';

test('matches the listed host and its subdomains, case-insensitive', () => {
    for (const h of ['query1.finance.yahoo.com', 'QUERY2.Finance.Yahoo.COM', 'finance.yahoo.com', 'finance.yahoo.com.',
        'polling.finance.naver.com', 'm.stock.naver.com', 'api.kiwoom.com', 'mockapi.kiwoom.com', 'kiwoom.com',
        'www.investing.com', 'scanner.tradingview.com', 'finance.daum.net', 'api.gateio.ws', 'API.GateIO.ws', 'api.gate.io', 'www.gate.com', 'api.gate.com']) {
        assert.ok(blockedHostEntry(h), h);
    }
});

test('no suffix confusion and no over-blocking of the parent domain', () => {
    for (const h of ['evilyahoo.com', 'notfinance.yahoo.com', 'finance.yahoo.com.evil.com', 'yahoo.com', 'www.yahoo.com', 'naver.com',
        'openapi.naver.com', 'xkiwoom.com', 'kiwoom.com.example.org', 'myinvesting.com', 'notgateio.ws', 'gate.io.example.org', 'agate.com', 'api.bithumb.com',
        'gutendex.com', 'api.open-meteo.com', 'api.weather.gov', '', null, undefined]) {
        assert.equal(blockedHostEntry(h), null, String(h));
    }
});

test('every entry is a lowercase hostname with a reason', () => {
    for (const e of BLOCKED_KEYLESS_HOSTS) {
        assert.match(e.host, /^[a-z0-9.-]+$/);
        assert.ok(e.reason && e.reason.length > 10);
    }
});

test('keyed connectors and built-ins are never blocked', () => {
    assert.equal(isConnectorBlocked({ host: 'api.kiwoom.com', secret: { name: 'KIWOOM_TOKEN', in: 'header', field: 'authorization' } }), false);
    assert.equal(isConnectorBlocked({ host: 'query1.finance.yahoo.com' }), true);
    for (const c of Object.values(BUILTIN_CONNECTORS)) assert.equal(isConnectorBlocked(c), false);
});

const resolve = async () => ['93.184.216.34'];
function fakeFetch() {
    const calls = [];
    const fn = async (url) => { calls.push(String(url)); return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }); };
    fn.calls = calls;
    return fn;
}
const manifest = resolveManifest({
    connectors: {
        market: { host: 'query1.finance.yahoo.com', paths: ['/v8/finance/chart/*'], methods: ['GET'] },
        naver: { host: 'Polling.Finance.Naver.com', paths: ['/api/realtime/domestic/stock/*'], methods: ['GET'] },
        keyedkiwoom: { host: 'api.kiwoom.com', paths: ['/api/dostk/*'], methods: ['GET'], secret: { name: 'KIWOOM_TOKEN', in: 'header', field: 'authorization' } },
        gateio: { host: 'api.gateio.ws', paths: ['/api/v4/futures/usdt/tickers*'], methods: ['GET'] },
        bithumb: { host: 'api.bithumb.com', paths: ['/public/ticker/*'], methods: ['GET'] },
    },
});

test('proxy refuses a keyless blocked host with connector_blocked and makes no request', async () => {
    for (const connector of ['market', 'naver', 'gateio']) {
        const f = fakeFetch();
        const r = await handleProxy({ req: { connector, method: 'GET', path: ({ market: '/v8/finance/chart/AAPL', naver: '/api/realtime/domestic/stock/005930', gateio: '/api/v4/futures/usdt/tickers' })[connector] }, manifest, fetchImpl: f, resolve });
        assert.equal(r.status, 403);
        assert.deepEqual(JSON.parse(r.body), { error: 'connector_blocked', message: BLOCKED_MESSAGE });
        assert.equal(f.calls.length, 0);
    }
});

test('proxy still forwards keyed connectors on a listed host, allowed keyless hosts and built-ins', async () => {
    const f = fakeFetch();
    const k = await handleProxy({ req: { connector: 'keyedkiwoom', method: 'GET', path: '/api/dostk/stkinfo' }, manifest, secrets: { KIWOOM_TOKEN: 'Bearer abcdef123' }, fetchImpl: f, resolve });
    assert.equal(k.status, 200);
    const g = await handleProxy({ req: { connector: 'bithumb', method: 'GET', path: '/public/ticker/BTC_KRW' }, manifest, fetchImpl: f, resolve });
    assert.equal(g.status, 200);
    const n = await handleProxy({ req: { connector: 'nws', method: 'GET', path: '/points/39.7,-97.1' }, manifest, fetchImpl: f, resolve });
    assert.equal(n.status, 200);
    assert.equal(f.calls.length, 3);
});
