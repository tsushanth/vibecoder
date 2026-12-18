import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { payHelpKey, paySection, payBanner, payConnect, PAY_UI_KEYS, PAY_BANNER_KEYS, PAY_CONNECT_KEYS } from './payKeys.ts';
import { SUPPORTED_LOCALES } from '../i18n/locales.ts';
import { stripeKeyProblem, safeWebhookUrl, safeStripeConnectUrl, createSecretsClient, parseSecretsResponse, buildSecretRows, submitSecret, SECRET_ERROR_KEYS, type SecretsClient } from './secrets.ts';

// Fixtures are assembled at runtime from fragments so no source line looks like a credential to a scanner.
const body = 'x'.repeat(24);
const key = (prefix: string, mode: string) => [prefix, mode, body].join('_');
const WHSEC = ['whsec', body].join('_');
const URL_OK = 'https://vibe-proxy.vibebuild.cc/my-app/pay/webhook';

// ---- key format checks (a wrong paste is caught before it is sent)
test('the secret key must be a secret (sk_) or restricted (rk_) key, test or live', () => {
  for (const ok of [key('sk', 'test'), key('sk', 'live'), key('rk', 'test'), key('rk', 'live')]) assert.equal(stripeKeyProblem('STRIPE_SECRET_KEY', ok), null, ok.slice(0, 8));
});
test('a publishable key gets its own message, other wrong pastes the generic format one', () => {
  assert.equal(stripeKeyProblem('STRIPE_SECRET_KEY', key('pk', 'test')), 'secrets.error.stripePublishable');
  assert.equal(stripeKeyProblem('STRIPE_SECRET_KEY', key('pk', 'live')), 'secrets.error.stripePublishable');
  for (const bad of [WHSEC, 'sk_test_', 'sk_test', key('sk', 'prod'), 'sk-test-' + body, body, 'Bearer ' + key('sk', 'test'), key('sk', 'test') + ' ' + body]) {
    assert.equal(stripeKeyProblem('STRIPE_SECRET_KEY', bad), 'secrets.error.stripeKeyFormat', bad.slice(0, 12));
  }
});
test('the webhook secret must start with whsec_; a secret key pasted there is refused', () => {
  assert.equal(stripeKeyProblem('STRIPE_WEBHOOK_SECRET', WHSEC), null);
  for (const bad of [key('sk', 'test'), 'whsec_', 'whsec', body, key('pk', 'test')]) assert.equal(stripeKeyProblem('STRIPE_WEBHOOK_SECRET', bad), 'secrets.error.stripeWebhookFormat', bad.slice(0, 8));
});
test('other secret names are never checked', () => {
  for (const name of ['WEATHER_KEY', 'STRIPE_KEY', 'STRIPE_SECRET_KEY_2']) assert.equal(stripeKeyProblem(name, 'anything'), null, name);
});

test('submitSecret refuses a wrong Stripe paste without sending and keeps the input (sent=false)', async () => {
  let sent = 0;
  const client = { set: async () => { sent += 1; return { ok: true as const }; } } as unknown as SecretsClient;
  assert.deepEqual(await submitSecret(client, 'p', 'STRIPE_SECRET_KEY', key('pk', 'test')), { ok: false, sent: false, errorKey: 'secrets.error.stripePublishable' });
  assert.deepEqual(await submitSecret(client, 'p', 'STRIPE_WEBHOOK_SECRET', key('sk', 'test')), { ok: false, sent: false, errorKey: 'secrets.error.stripeWebhookFormat' });
  assert.equal(sent, 0);
  assert.deepEqual(await submitSecret(client, 'p', 'STRIPE_SECRET_KEY', `  ${key('sk', 'test')}\n`), { ok: true, sent: true }, 'trimmed before the format check');
  assert.equal(sent, 1);
});

// ---- help copy
test('only the two Stripe names have row help', () => {
  assert.equal(payHelpKey('STRIPE_SECRET_KEY'), 'secrets.pay.secretKeyHelp');
  assert.equal(payHelpKey('STRIPE_WEBHOOK_SECRET'), 'secrets.pay.webhookSecretHelp');
  assert.equal(payHelpKey('WEATHER_KEY'), null);
});

// ---- webhook URL safety
test('the webhook URL is shown only when it is an https /<app>/pay/webhook URL without credentials, query or fragment', () => {
  assert.equal(safeWebhookUrl(URL_OK), URL_OK);
  for (const bad of [null, undefined, 5, '', 'http://vibe-proxy.vibebuild.cc/a-app/pay/webhook', 'javascript:alert(1)', 'https://u:p@vibe-proxy.vibebuild.cc/a-app/pay/webhook',
    URL_OK + '?x=1', URL_OK + '#f', 'https://vibe-proxy.vibebuild.cc:443/a-app/pay/webhook', 'HTTPS://Vibe-Proxy.vibebuild.cc/a-app/pay/webhook', ' '+URL_OK, 'https://vibe-proxy.vibebuild.cc/a-app/pay/checkout', 'https://vibe-proxy.vibebuild.cc/pay/webhook', 'https://vibe-proxy.vibebuild.cc/A_app/pay/webhook', 'https://vibe-proxy.vibebuild.cc/a/b/pay/webhook']) {
    assert.equal(safeWebhookUrl(bad), null, String(bad));
  }
});

// ---- the response parser keeps purpose and the pay section
test('parseSecretsResponse keeps a short purpose hint and the pay webhook URL, and drops anything unsafe', () => {
  const r = parseSecretsResponse({ secrets: [], required: [{ name: 'STRIPE_SECRET_KEY', connectors: ['pay'], purpose: 'Your key' }, { name: 'B_KEY', connectors: [], purpose: 'x'.repeat(500) }, { name: 'C_KEY', connectors: [], purpose: 'a\u0000b' }, { name: 'D_KEY', connectors: [], purpose: 5 }], pay: { webhookUrl: URL_OK, extra: 1 } });
  assert.deepEqual(r, { secrets: [], required: [{ name: 'STRIPE_SECRET_KEY', connectors: ['pay'], purpose: 'Your key' }, { name: 'B_KEY', connectors: [] }, { name: 'C_KEY', connectors: [] }, { name: 'D_KEY', connectors: [] }], pay: { webhookUrl: URL_OK } });
  assert.deepEqual(parseSecretsResponse({ pay: { webhookUrl: 'http://evil.test/a-app/pay/webhook' } })?.pay, { webhookUrl: null });
  assert.deepEqual(parseSecretsResponse({ pay: { webhookUrl: null } })?.pay, { webhookUrl: null });
  assert.equal('pay' in (parseSecretsResponse({ pay: 'x' }) ?? {}), false);
  assert.equal('pay' in (parseSecretsResponse({}) ?? {}), false);
});

// ---- the pay section of the panel
test('paySection is null unless a required key belongs to the pay connector; it carries the URL and the pay rows', () => {
  const none = parseSecretsResponse({ secrets: [], required: [{ name: 'A_KEY', connectors: ['x'] }] })!;
  assert.equal(paySection(none), null);
  const data = parseSecretsResponse({ secrets: [{ name: 'STRIPE_SECRET_KEY', updatedAt: null }], required: [{ name: 'A_KEY', connectors: ['x'] }, { name: 'STRIPE_SECRET_KEY', connectors: ['pay'] }, { name: 'STRIPE_WEBHOOK_SECRET', connectors: ['pay'] }], pay: { webhookUrl: URL_OK } })!;
  assert.deepEqual(paySection(data), { webhookUrl: URL_OK, names: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] });
  const noUrl = parseSecretsResponse({ secrets: [], required: [{ name: 'STRIPE_SECRET_KEY', connectors: ['pay'] }] })!;
  assert.deepEqual(paySection(noUrl), { webhookUrl: null, names: ['STRIPE_SECRET_KEY'] });
});
test('buildSecretRows carries the purpose through', () => {
  const rows = buildSecretRows([{ name: 'STRIPE_SECRET_KEY', connectors: ['pay'], purpose: 'Hint' }, { name: 'A_KEY', connectors: [] }], []);
  assert.equal(rows[0].purpose, 'Hint'); assert.equal('purpose' in rows[1], false);
});

// ---- copy exists in every locale and says the right things
const dir = fileURLToPath(new URL('../i18n/messages/', import.meta.url));
const get = (m: unknown, key: string) => key.split('.').reduce((o: unknown, p) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[p] : undefined), m);
test('every pay string and new error key exists in all locale files', () => {
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(dir + f, 'utf8'));
    for (const k of [...PAY_UI_KEYS, 'secrets.error.stripePublishable', 'secrets.error.stripeKeyFormat', 'secrets.error.stripeWebhookFormat']) {
      const v = get(m, k); assert.equal(typeof v, 'string', `${f} is missing ${k}`); assert.ok((v as string).trim().length > 0, `${f} ${k}`);
    }
  }
  for (const k of ['secrets.error.stripePublishable', 'secrets.error.stripeKeyFormat', 'secrets.error.stripeWebhookFormat']) assert.ok((SECRET_ERROR_KEYS as readonly string[]).includes(k), k);
});
test('the English copy names the prefixes, the test key advice and the webhook step', () => {
  const en = JSON.parse(fs.readFileSync(dir + 'en.json', 'utf8'));
  const g = (k: string) => get(en, k) as string;
  assert.match(g('secrets.pay.secretKeyHelp'), /sk_/); assert.match(g('secrets.pay.secretKeyHelp'), /rk_/); assert.match(g('secrets.pay.secretKeyHelp'), /sk_test_/);
  assert.match(g('secrets.pay.webhookSecretHelp'), /whsec_/);
  assert.match(g('secrets.pay.testFirst'), /test/i); assert.match(g('secrets.pay.testFirst'), /sk_test_/);
  assert.match(g('secrets.pay.webhookUrlLabel'), /webhook/i);
  assert.match(g('secrets.error.stripePublishable'), /pk_|publishable/i);
});

// ---- "payments are off" banner (an app that sells things, no Stripe secret key stored)
test('parse: pay.ready and pay.failedCheckouts7d are kept only when well formed', () => {
  const p = (pay: unknown) => parseSecretsResponse({ secrets: [], required: [], pay })?.pay;
  assert.deepEqual(p({ webhookUrl: URL_OK, ready: false, failedCheckouts7d: 3 }), { webhookUrl: URL_OK, ready: false, failedCheckouts7d: 3 });
  assert.deepEqual(p({ webhookUrl: URL_OK, ready: true }), { webhookUrl: URL_OK, ready: true });
  for (const bad of [-1, 1.5, '3', null, NaN, 2_000_000]) assert.deepEqual(p({ webhookUrl: null, ready: 'yes', failedCheckouts7d: bad }), { webhookUrl: null }, String(bad));
});
test('banner: shown while the key is missing, with the tried count when known; hidden once a key is stored or the app sells nothing', () => {
  const data = (pay: object | undefined, secrets: string[] = []) => ({ secrets: secrets.map((name) => ({ name, updatedAt: null })), required: [], ...(pay ? { pay: { webhookUrl: null, ...pay } } : {}) });
  assert.deepEqual(payBanner(data({ ready: false, failedCheckouts7d: 3 })), { tried: 3 });
  assert.deepEqual(payBanner(data({ ready: false })), { tried: null });
  assert.deepEqual(payBanner(data({})), { tried: null }, 'an older server without ready: decided from the stored keys');
  assert.equal(payBanner(data({ ready: true })), null);
  assert.equal(payBanner(data({}, ['STRIPE_SECRET_KEY'])), null);
  assert.equal(payBanner(data(undefined)), null);
  assert.equal(payBanner(null), null);
});
test('banner strings exist in every web language, and the tried line keeps its count', () => {
  for (const l of SUPPORTED_LOCALES) {
    const m = JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../i18n/messages/parts/pay.${l}.json`, import.meta.url)), 'utf8'));
    for (const k of PAY_BANNER_KEYS) {
      const v = k.split('.').reduce((o: any, part) => o?.[part], m);
      assert.equal(typeof v, 'string', `${l} ${k}`); assert.ok(v.trim().length > 0, `${l} ${k}`);
    }
    assert.match(m.payBanner.tried, /\{count, plural,.*#/, l);
    assert.match(m.payBanner.step2, /sk_test_/, l);
  }
});

// ---- Stripe Connect (only while the server has it switched on: pay.connect present)
test('parse: pay.connect is kept only when well formed, booleans only', () => {
  const p = (connect: unknown) => parseSecretsResponse({ secrets: [], required: [], pay: { webhookUrl: null, connect } })?.pay?.connect;
  assert.deepEqual(p({ connected: true, chargesEnabled: true, detailsSubmitted: true, livemode: false, accountId: 'acct_X' }), { connected: true, chargesEnabled: true, detailsSubmitted: true, livemode: false });
  assert.deepEqual(p({ connected: false, chargesEnabled: 'yes' }), { connected: false, chargesEnabled: false, detailsSubmitted: false, livemode: false });
  for (const bad of [undefined, null, 'x', [], { connected: 'true' }]) assert.equal(p(bad), undefined, JSON.stringify(bad));
});
test('connect view: off / pending / connected; null without connect (manual banner instead) or for a creator on the manual key', () => {
  const data = (connect: object | undefined, secrets: string[] = [], tried?: number) => ({ secrets: secrets.map((name) => ({ name, updatedAt: null })), required: [], pay: { webhookUrl: null, ...(tried !== undefined ? { failedCheckouts7d: tried } : {}), ...(connect ? { connect: { chargesEnabled: false, detailsSubmitted: false, livemode: false, ...connect } } : {}) } });
  assert.deepEqual(payConnect(data({ connected: false }, [], 3)), { state: 'off', tried: 3, livemode: false });
  assert.deepEqual(payConnect(data({ connected: true }, [], 3)), { state: 'pending', tried: 3, livemode: false });
  assert.deepEqual(payConnect(data({ connected: true, chargesEnabled: true, livemode: true }, [], 3)), { state: 'connected', tried: null, livemode: true });
  assert.equal(payConnect(data(undefined)), null);
  assert.equal(payConnect(data({ connected: false }, ['STRIPE_SECRET_KEY'])), null);
  assert.equal(payConnect(data({ connected: true, chargesEnabled: true }, ['STRIPE_SECRET_KEY']))?.state, 'connected');
  assert.equal(payConnect(null), null);
});
test('only Stripe https pages may be opened from the Connect button', () => {
  assert.equal(safeStripeConnectUrl('https://connect.stripe.com/setup/s/acct_1/abc'), 'https://connect.stripe.com/setup/s/acct_1/abc');
  for (const bad of ['http://connect.stripe.com/x', 'https://connect.stripe.com.evil.example/x', 'https://evilstripe.com/x', 'https://u:p@connect.stripe.com/', 'https://connect.stripe.com:8443/', 'javascript:alert(1)', 42, null]) assert.equal(safeStripeConnectUrl(bad), null, String(bad));
});
test('client: connectStart posts {client:"web"} to /stripe-connect/start and refuses a non-Stripe url; connectRemove sends DELETE', async () => {
  const calls: { url: string; method?: string; body?: unknown }[] = [];
  let answer: unknown = { url: 'https://connect.stripe.com/setup/s/acct_1/abc' };
  const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url, method: init.method, body: init.body }); return new Response(init.method === 'DELETE' ? null : JSON.stringify(answer), { status: init.method === 'DELETE' ? 204 : 200 }); }) as unknown as typeof fetch;
  const c = createSecretsClient({ baseUrl: 'https://api.test', fetchImpl, withAuth: async (h) => ({ ...h, Authorization: 'Bearer t' }) });
  assert.deepEqual(await c.connectStart('p1'), { ok: true, data: { url: 'https://connect.stripe.com/setup/s/acct_1/abc' } });
  assert.deepEqual([calls[0].url, calls[0].method, calls[0].body], ['https://api.test/api/projects/p1/stripe-connect/start', 'POST', '{"client":"web"}']);
  answer = { url: 'https://evil.example/' };
  assert.equal((await c.connectStart('p1')).ok, false);
  assert.deepEqual(await c.connectRemove('p1'), { ok: true });
  assert.deepEqual([calls[2].url, calls[2].method], ['https://api.test/api/projects/p1/stripe-connect', 'DELETE']);
});
test('connect strings exist in every web language', () => {
  for (const l of SUPPORTED_LOCALES) {
    const m = JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../i18n/messages/parts/pay.${l}.json`, import.meta.url)), 'utf8'));
    for (const k of PAY_CONNECT_KEYS) {
      const v = k.split('.').reduce((o: any, part) => o?.[part], m);
      assert.equal(typeof v, 'string', `${l} ${k}`); assert.ok(v.trim().length > 0, `${l} ${k}`);
    }
    assert.match(m.payBanner.connect.action, /Stripe/, l);
  }
});
