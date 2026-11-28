import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { normalizeIp, clientIp, ipLabel } = await import('../../lib/clientIp.js');

test('IPv4 and IPv4-mapped IPv6 are the plain IPv4 address', () => {
    assert.equal(normalizeIp('203.0.113.9'), '203.0.113.9');
    assert.equal(normalizeIp('::ffff:203.0.113.9'), '203.0.113.9');
    assert.equal(normalizeIp(' 203.0.113.9 '), '203.0.113.9');
});

test('IPv6 is bucketed by /64: any address in one /64 is one caller, a different /64 is another', () => {
    const a = normalizeIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
    assert.equal(a, '2001:db8:1:2::/64');
    assert.equal(normalizeIp('2001:0db8:0001:0002:0:0:0:1'), a);
    assert.equal(normalizeIp('2001:db8:1:2::9'), a);
    assert.equal(normalizeIp('2001:DB8:1:2:ffff:ffff:ffff:ffff'), a);
    assert.notEqual(normalizeIp('2001:db8:1:3::1'), a);
    assert.equal(normalizeIp('::1'), '0:0:0:0::/64');
});

test('junk and empty values never throw and never become a shared real address', () => {
    assert.equal(normalizeIp(undefined), 'unknown');
    assert.equal(normalizeIp(''), 'unknown');
    assert.equal(typeof normalizeIp('not-an-ip:::zz'), 'string');
});

test('on Fly (FLY_APP_NAME set) the caller is Fly-Client-IP, not the shared last X-Forwarded-For hop that req.ip yields', () => {
    const env = { FLY_APP_NAME: 'vibecoder-api' };
    // trust proxy 1 on Fly: req.ip is the app's own shared address (the last hop), the real caller is only in fly-client-ip
    const reqA = { ip: '172.16.0.5', headers: { 'fly-client-ip': '198.51.100.7', 'x-forwarded-for': '198.51.100.7, 172.16.0.5' } };
    const reqB = { ip: '172.16.0.5', headers: { 'fly-client-ip': '198.51.100.8', 'x-forwarded-for': '198.51.100.8, 172.16.0.5' } };
    assert.equal(clientIp(reqA, env), '198.51.100.7');
    assert.notEqual(clientIp(reqA, env), clientIp(reqB, env));
    assert.equal(clientIp(reqA, {}), '172.16.0.5');   // elsewhere (tests, local): req.ip, so a spoofed header means nothing
    assert.equal(clientIp(reqB, {}), '172.16.0.5');
});

test('on Fly without the header, or with a blank one, it falls back to req.ip rather than a shared "unknown"', () => {
    const env = { FLY_APP_NAME: 'x' };
    assert.equal(clientIp({ ip: '192.0.2.4', headers: {} }, env), '192.0.2.4');
    assert.equal(clientIp({ ip: '192.0.2.4', headers: { 'fly-client-ip': '  ' } }, env), '192.0.2.4');
});

test('the log label is short, stable and not the address', () => {
    assert.equal(ipLabel('203.0.113.9'), ipLabel('203.0.113.9'));
    assert.notEqual(ipLabel('203.0.113.9'), ipLabel('203.0.113.10'));
    assert.doesNotMatch(ipLabel('203.0.113.9'), /203|113/);
    assert.equal(ipLabel('x').length, 8);
});
