import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    splitDomain, isCloudflareAddress, buildDnsGuide, inspectDns, primaryProblem, nextCheckDelayMs,
} from '../../services/domainDns.js';
import { normalizeIp } from '../../services/domainService.js';

const A = ['66.241.125.51'];
const AAAA = ['2a09:8280:1::117:24da:0'];
const expect = (domain = 'www.shop.example') => ({
    cnameTarget: 'my-app.vibebuild.cc', a: A, aaaa: AAAA, txtName: `_vibebuilder.${domain}`, txtValue: 'vibe-verify-abc', normalizeIp,
});

// A fake resolver: every answer is data, nothing touches the network.
function fakeDns({ cname = [], a = [], aaaa = [], txt = [], ns = ['ns1.provider.example'], nxdomain = false, error = null } = {}) {
    const fail = (code) => Object.assign(new Error(code), { code });
    const answer = (list, empty = 'ENODATA') => async () => {
        if (error) throw fail(error);
        if (list.length) return list;
        throw fail(nxdomain ? 'ENOTFOUND' : empty);
    };
    return {
        resolveCname: answer(cname), resolve4: answer(a), resolve6: answer(aaaa), resolveTxt: answer(txt),
        resolveNs: async () => { if (!ns.length) throw fail('ENOTFOUND'); return ns; },
    };
}

test('splitDomain tells a root domain from a subdomain, including two-level endings', () => {
    assert.deepEqual(splitDomain('example.com'), { apex: 'example.com', isApex: true, host: '@', suffix: 'com' });
    assert.deepEqual(splitDomain('www.example.com'), { apex: 'example.com', isApex: false, host: 'www', suffix: 'com' });
    assert.deepEqual(splitDomain('app.shop.example.com'), { apex: 'example.com', isApex: false, host: 'app.shop', suffix: 'com' });
    assert.deepEqual(splitDomain('brand.co.uk'), { apex: 'brand.co.uk', isApex: true, host: '@', suffix: 'co.uk' });
    assert.deepEqual(splitDomain('www.brand.co.uk'), { apex: 'brand.co.uk', isApex: false, host: 'www', suffix: 'co.uk' });
});

test('isCloudflareAddress recognises proxy ranges and nothing else', () => {
    for (const ip of ['104.21.5.9', '172.67.1.2', '188.114.97.3', '2606:4700:3030::6815:1', '2606:4700::1']) assert.equal(isCloudflareAddress(ip), true, ip);
    for (const ip of ['66.241.125.51', '8.8.8.8', '2a09:8280:1::117:24da:0', 'not-an-ip', '']) assert.equal(isCloudflareAddress(ip), false, ip);
});

test('guide for a subdomain: one CNAME, host field explained, provider traps listed', () => {
    const g = buildDnsGuide({ domain: 'www.shop.example', cnameTarget: 'my-app.vibebuild.cc', a: A, aaaa: AAAA, txtName: '_vibebuilder.www.shop.example', txtValue: 'vibe-verify-abc' });
    assert.equal(g.kind, 'subdomain');
    assert.deepEqual(g.recommended, [{ type: 'CNAME', host: 'www', fullName: 'www.shop.example', value: 'my-app.vibebuild.cc', ttl: 300 }]);
    assert.ok(g.alternatives.some((r) => r.type === 'A' && r.value === A[0]));
    assert.equal(g.ownershipTxt.value, 'vibe-verify-abc');
    const text = g.notes.join(' ');
    assert.match(text, /type "www"/);
    assert.match(text, /grey cloud/);
    assert.match(text, /Delete any existing A, AAAA or CNAME/);
    assert.match(text, /forwarding/);
});

test('guide for a root domain: A and AAAA, no CNAME, suggests www', () => {
    const g = buildDnsGuide({ domain: 'shop.example', cnameTarget: 'my-app.vibebuild.cc', a: A, aaaa: AAAA, txtName: '_vibebuilder.shop.example', txtValue: 't' });
    assert.equal(g.kind, 'root');
    assert.deepEqual(g.recommended.map((r) => [r.type, r.host, r.value]), [['A', '@', A[0]], ['AAAA', '@', AAAA[0]]]);
    assert.ok(!g.recommended.some((r) => r.type === 'CNAME'));
    assert.match(g.notes[0], /root domain/);
    assert.match(g.notes[0], /www\.shop\.example/);
    assert.equal(g.ownershipTxt.host, '_vibebuilder');
});

test('inspect: correct CNAME points here with no problems', async () => {
    const r = await inspectDns('www.shop.example', { dns: fakeDns({ cname: ['my-app.vibebuild.cc.'], a: A, txt: [['vibe-verify-abc']] }), expect: expect() });
    assert.equal(r.pointsHere, true);
    assert.equal(r.via, 'cname');
    assert.deepEqual(r.problems, []);
});

test('inspect: nothing set yet gives a precise "add this" instruction', async () => {
    const sub = await inspectDns('www.shop.example', { dns: fakeDns(), expect: expect() });
    assert.equal(sub.pointsHere, false);
    assert.equal(primaryProblem(sub).code, 'no_record');
    assert.match(primaryProblem(sub).fix, /CNAME record named "www" pointing to my-app\.vibebuild\.cc/);
    const root = await inspectDns('shop.example', { dns: fakeDns(), expect: expect('shop.example') });
    assert.match(primaryProblem(root).fix, /A and AAAA/);
});

test('inspect: an unregistered domain is named as such, not as a missing record', async () => {
    const r = await inspectDns('www.nothere.example', { dns: fakeDns({ nxdomain: true, ns: [] }), expect: expect('www.nothere.example') });
    assert.equal(r.registered, false);
    assert.equal(primaryProblem(r).code, 'domain_not_registered');
});

test('inspect: CNAME to the wrong place says where it points', async () => {
    const r = await inspectDns('www.shop.example', { dns: fakeDns({ cname: ['parked.registrar.example.'] }), expect: expect() });
    assert.equal(r.pointsHere, false);
    assert.equal(primaryProblem(r).code, 'cname_wrong_target');
    assert.match(primaryProblem(r).message, /parked\.registrar\.example/);
});

test('inspect: an A record at a parking page address is named, with the fix', async () => {
    const r = await inspectDns('shop.example', { dns: fakeDns({ a: ['203.0.113.50'] }), expect: expect('shop.example') });
    assert.equal(primaryProblem(r).code, 'a_wrong_address');
    assert.match(primaryProblem(r).fix, /Replace the A\/AAAA records/);
});

test('inspect: Cloudflare proxy addresses are recognised and the creator is told to go grey', async () => {
    const r = await inspectDns('www.shop.example', { dns: fakeDns({ a: ['104.21.5.9', '172.67.1.2'], aaaa: ['2606:4700:3030::6815:1'] }), expect: expect() });
    assert.equal(r.pointsHere, false);
    assert.equal(primaryProblem(r).code, 'cloudflare_proxied');
    assert.match(primaryProblem(r).fix, /orange cloud/);
});

test('inspect: root domain with our A record but a stray AAAA elsewhere points here but is flagged', async () => {
    const r = await inspectDns('shop.example', { dns: fakeDns({ a: A, aaaa: ['2001:db8::1'], txt: [['vibe-verify-abc']] }), expect: expect('shop.example') });
    assert.equal(r.pointsHere, true);
    assert.deepEqual(r.problems.map((p) => p.code), ['mixed_records']);
});

test('inspect: only the ownership TXT is not enough', async () => {
    const r = await inspectDns('www.shop.example', { dns: fakeDns({ txt: [['vibe-verify-abc']] }), expect: expect() });
    assert.equal(r.ownershipTxt, true);
    assert.equal(r.pointsHere, false);
    assert.ok(r.problems.some((p) => p.code === 'only_txt'));
});

test('inspect: a resolver outage is reported as ours, not as a missing record', async () => {
    const r = await inspectDns('www.shop.example', { dns: fakeDns({ error: 'ESERVFAIL' }), expect: expect() });
    assert.equal(r.transient, true);
    assert.deepEqual(r.problems.map((p) => p.code), ['dns_unreachable']);
});

test('retry schedule is quick at first and patient later', () => {
    const min = 60_000;
    assert.equal(nextCheckDelayMs(0), min);
    assert.equal(nextCheckDelayMs(14 * min), min);
    assert.equal(nextCheckDelayMs(30 * min), 5 * min);
    assert.equal(nextCheckDelayMs(5 * 60 * min), 30 * min);
    assert.equal(nextCheckDelayMs(3 * 24 * 60 * min), 6 * 60 * min);
});

test('inspect: pointing here without the ownership TXT is called out, with the exact record to add', async () => {
    const r = await inspectDns('www.shop.example', { dns: fakeDns({ cname: ['my-app.vibebuild.cc.'] }), expect: expect() });
    assert.equal(r.pointsHere, true);
    assert.equal(r.ownershipTxt, false);
    const p = r.problems.find((x) => x.code === 'ownership_txt_missing');
    assert.ok(p);
    assert.match(p.fix, /_vibebuilder\.www\.shop\.example/);
    assert.match(p.fix, /vibe-verify-abc/);
});

test('guide: the ownership TXT is listed as required', () => {
    const g = buildDnsGuide({ domain: 'www.shop.example', cnameTarget: 'my-app.vibebuild.cc', a: A, aaaa: AAAA, txtName: '_vibebuilder.www.shop.example', txtValue: 't' });
    assert.match(g.ownershipTxt.note, /^Required/);
});
