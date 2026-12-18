// Report items 7 and 9: the app's maker is told to the proxy on every registration (so admin views can check vibe.auth.isMaker()), and a
// new app that names itself gets that name as its title. Fakes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerDeployedApp, makerEmailFor } from '../../services/appRegistry.js';
import { ProxyAdminError } from '../../services/proxyAdmin.js';
import { brandFromHtml, brandTitleFromBundle, deriveTitle } from '../../lib/projectTitle.js';
import { zip, file } from '../helpers/zip.mjs';

const PID = '0e537567-147f-47f8-975a-890e1a4fb78f';
const fake = (over = {}) => {
    const calls = [];
    return { configured: true, calls, ensureApp: async (a) => { calls.push(['ensure', a]); }, setEnabled: async (a, e) => { calls.push(['enabled', a, e]); }, setManifest: async () => {}, setMaker: async (a, e) => { calls.push(['maker', a, e]); if (over.maker) throw over.maker; } };
};

test('registration tells the proxy the maker before the app is enabled', async () => {
    const p = fake();
    assert.equal(await registerDeployedApp(p, 'my-shop', () => {}, { projectId: PID, makerEmail: 'ann@example.com' }), true);
    assert.deepEqual(p.calls, [['ensure', 'my-shop'], ['maker', 'my-shop', 'ann@example.com'], ['enabled', 'my-shop', true]]);
});

test('an unknown maker clears it, so a reused subdomain never keeps the previous project\'s maker', async () => {
    const p = fake();
    await registerDeployedApp(p, 'my-shop', () => {}, { projectId: PID, makerEmail: null });
    assert.deepEqual(p.calls.find((c) => c[0] === 'maker'), ['maker', 'my-shop', null]);
});

test('the maker step never fails a deploy: off on the proxy (not_found) is silent, other errors are logged by code only', async () => {
    const logs = [];
    assert.equal(await registerDeployedApp(fake({ maker: new ProxyAdminError(404, 'not_found') }), 'my-shop', (m) => logs.push(m), { projectId: PID, makerEmail: 'a@b.co' }), true);
    assert.deepEqual(logs, []);
    assert.equal(await registerDeployedApp(fake({ maker: new ProxyAdminError(0, 'timeout') }), 'my-shop', (m) => logs.push(m), { projectId: PID, makerEmail: 'a@b.co' }), true);
    assert.equal(logs.length, 1); assert.match(logs[0], /maker failed app=my-shop code=timeout/); assert.doesNotMatch(logs[0], /a@b\.co/);
});

test('without a project id, or with an older proxy client, nothing is sent', async () => {
    const p = fake();
    await registerDeployedApp(p, 'my-shop', () => {}, { makerEmail: 'a@b.co' });
    assert.equal(p.calls.some((c) => c[0] === 'maker'), false);
    const old = fake(); delete old.setMaker;
    assert.equal(await registerDeployedApp(old, 'my-shop', () => {}, { projectId: PID }), true);
});

test('makerEmailFor reads the project creator and their address; anything missing is null', async () => {
    const db = (project, user) => ({ from: (t) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: t === 'projects' ? project : user }) }) }) }) });
    assert.equal(await makerEmailFor(PID, { supabase: db({ creator_id: 'u1' }, { email: 'ann@example.com' }) }), 'ann@example.com');
    assert.equal(await makerEmailFor(PID, { supabase: db(null, null) }), null);
    assert.equal(await makerEmailFor(PID, { supabase: db({ creator_id: 'u1' }, { email: 'telegram-user' }) }), null);
    assert.equal(await makerEmailFor(PID, { supabase: { from: () => { throw new Error('down'); } } }), null);
});

test('brand title: read from <meta name="application-name">, cleaned; placeholders and odd lengths are ignored', () => {
    assert.equal(brandFromHtml('<meta name="application-name" content="Honeycrumb">'), 'Honeycrumb');
    assert.equal(brandFromHtml('<meta content="Bodega &amp; Sol" name="application-name">'), 'Bodega & Sol');
    for (const bad of ['My App', 'VibeBuild', 'x', 'y'.repeat(31)]) assert.equal(brandFromHtml(`<meta name="application-name" content="${bad}">`), null, bad);
    assert.equal(brandFromHtml('<title>Streaks</title>'), null);
    assert.equal(brandFromHtml(null), null);
});

test('brand title from a stored bundle; a bundle without one keeps the title cut from the prompt', () => {
    assert.equal(brandTitleFromBundle(zip([file('index.html', '<html><head><meta name="application-name" content="Forkcast"></head></html>')])), 'Forkcast');
    assert.equal(brandTitleFromBundle(zip([file('index.html', '<html></html>')])), null);
    assert.equal(brandTitleFromBundle('not a zip'), null);
    assert.equal(deriveTitle('a small shop page where people can order by WhatsApp'), 'A Small Shop Page');
});
