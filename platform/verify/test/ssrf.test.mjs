import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateAddress, checkUrl } from '../../vibe-proxy/ssrf.js';

const pub = async () => ['203.0.113.10'];

test('S-6: every private, reserved or tunnelled address form is refused (IPv6 forms that embed an IPv4 address, NAT64, 6to4, site-local)', () => {
    for (const a of ['::', '::1', '::7f00:1', '::127.0.0.1', '::a00:1', '0:0:0:0:0:0:7f00:1', '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', '64:ff9b:1::1', '2002:7f00:1::', '2002:a00:1::1', '2002:c0a8:1::',
        'fec0::1', 'fc00::1', 'fd12:3456::1', 'fdaa:0:1::2', 'fe80::1', 'febf::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.1.2.3', '::ffff:a9fe:a9fe', '[::1]', '2001:db8::1', '2001::1']) {
        assert.equal(isPrivateAddress(a), true, a);
    }
    for (const a of ['0.0.0.0', '10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '198.18.0.1', '198.19.255.255', '192.0.0.1', '224.0.0.1', '255.255.255.255', 'not-an-address', '1.2.3']) {
        assert.equal(isPrivateAddress(a), true, a);
    }
    for (const a of ['8.8.8.8', '203.0.113.10', '93.184.216.34', '198.17.255.255', '198.20.0.1', '172.15.0.1', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4009:81f::200e', '::ffff:8.8.8.8']) {
        assert.equal(isPrivateAddress(a), false, a);
    }
});

test('S-6: single-label hosts and internal suffixes are refused; an ordinary public name passes; DNS answers are all checked', async () => {
    for (const u of ['https://redis/', 'https://metadata/', 'https://db.internal/', 'https://x.local/', 'https://x.localhost/', 'https://localhost/', 'https://[::7f00:1]/', 'https://[64:ff9b::7f00:1]/', 'https://[2002:7f00:1::]/', 'https://[fec0::1]/', 'https://198.18.0.1/', 'https://[fdaa::1]/', 'https://[::ffff:7f00:1]/']) {
        assert.equal((await checkUrl(u, { resolve: pub })).ok, false, u);
    }
    assert.equal((await checkUrl('https://acme.example.com/', { resolve: pub })).ok, true);
    assert.equal((await checkUrl('https://acme.example.com/', { resolve: async () => ['203.0.113.10', 'fdaa::5'] })).ok, false, 'one private answer is enough to refuse');
    assert.equal((await checkUrl('https://acme.example.com/', { resolve: async () => ['64:ff9b::7f00:1'] })).ok, false);
    assert.equal((await checkUrl('https://acme.example.com/', { resolve: async () => [] })).ok, false);
});
