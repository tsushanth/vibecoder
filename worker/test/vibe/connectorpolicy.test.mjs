import test from 'node:test';
import assert from 'node:assert/strict';
import { parseManifestFile, BLOCKED_HOSTS } from '../../lib/connectors.js';
import { vibeProblems, VIBE_RULES, OPEN_METEO_CREDIT_PROBLEM } from '../../lib/vibe.js';
import { BLOCKED_KEYLESS_HOSTS } from '../../lib/vendor/hostpolicy.js';

const manifest = (connectors) => JSON.stringify({ connectors });
const page = (js) => `<!DOCTYPE html><html><head><script src="vibe.js"></script></head><body><script>${js}</script></body></html>`;
const problems = (files) => vibeProblems(files, { enabled: true });

test('a keyless connector on a refused host is a manifest problem; keyed and allowed hosts are not', () => {
    for (const host of ['query1.finance.yahoo.com', 'polling.finance.naver.com', 'api.kiwoom.com', 'api.gateio.ws', 'API.GATE.IO', 'www.gate.com', 'scanner.tradingview.com']) {
        const r = parseManifestFile(manifest({ market: { host, paths: ['/v1/*'], methods: ['GET'] } }));
        assert.equal(r.ok, false, host);
        assert.match(r.problems.join(' '), /refuses keyless access/, host);
    }
    const keyed = parseManifestFile(manifest({ k: { host: 'api.kiwoom.com', paths: ['/api/*'], methods: ['GET'], secret: { name: 'KIWOOM_TOKEN', in: 'header', field: 'authorization' } } }));
    assert.equal(keyed.ok, true, JSON.stringify(keyed.problems));
    for (const host of ['api.bithumb.com', 'api.open-meteo.com', 'gutendex.com', 'notgateio.ws', 'agate.com']) {
        assert.equal(parseManifestFile(manifest({ x: { host, paths: ['/v1/*'], methods: ['GET'] } })).ok, true, host);
    }
});

test('the build rules name every refused host, and Open-Meteo with its attribution line', () => {
    assert.deepEqual(BLOCKED_HOSTS, BLOCKED_KEYLESS_HOSTS.map((e) => e.host));
    for (const h of BLOCKED_HOSTS) assert.ok(VIBE_RULES.includes(h), h);
    assert.ok(VIBE_RULES.includes('"Weather data by Open-Meteo.com" with a link to https://open-meteo.com/'));
});

test('the build check sends back a blocked connector through the fix pass', () => {
    const p = problems({ 'index.html': page('vibe.api("market","/v8/finance/chart/AAPL").catch(function(){})'), 'vibe.manifest.json': manifest({ market: { host: 'query1.finance.yahoo.com', paths: ['/v8/finance/chart/*'], methods: ['GET'] } }) });
    assert.ok(p.some((x) => /vibe\.manifest\.json is invalid: .*refuses keyless access/.test(x)), p.join('\n'));
});

test('an app on Open-Meteo must credit it; with the credit (or without Open-Meteo) there is no problem', () => {
    const m = manifest({ weather: { host: 'api.open-meteo.com', paths: ['/v1/forecast*'], methods: ['GET'] } });
    const js = 'vibe.api("weather","/v1/forecast",{query:{latitude:1,longitude:2}}).catch(function(){})';
    assert.ok(problems({ 'index.html': page(js), 'vibe.manifest.json': m }).includes(OPEN_METEO_CREDIT_PROBLEM));
    const credited = page(js).replace('<body>', '<body><p>Weather data by <a href="https://open-meteo.com/">Open-Meteo.com</a></p>');
    assert.ok(!problems({ 'index.html': credited, 'vibe.manifest.json': m }).includes(OPEN_METEO_CREDIT_PROBLEM));
    const other = manifest({ books: { host: 'gutendex.com', paths: ['/books*'], methods: ['GET'] } });
    assert.ok(!problems({ 'index.html': page('vibe.api("books","/books").catch(function(){})'), 'vibe.manifest.json': other }).includes(OPEN_METEO_CREDIT_PROBLEM));
});
