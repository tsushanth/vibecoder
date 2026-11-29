// Integration of the hooks.js module (WhatsApp order link, phone normaliser, formatting, fallbacks) into direct generation, the same way
// lib/vibe.js integrates vibe.js: the platform adds the real file, a model-written one never ships, and the rules block teaches the API.
// Everything here is inert unless the pack-hooks flag is on (PACK_HOOKS_ENABLED=true in server.js), so current builds do not change.
// assets/hooks-pay.js (UPI / Pix / bank block) is NOT wired: nothing here loads or injects it.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const HOOKS_FILE = 'hooks.js';
export const CONFIG_FILE = 'pack.config.js';

export const TEXT_FILE = /\.(html?|jsx?|mjs|cjs|tsx?|json|svg|vue)$/i;
const isHooksFile = (p) => path.basename(p) === HOOKS_FILE;
// the first line of every build of the platform file: how an older copy in an existing project is recognised
export const isPlatformHooks = (c) => typeof c === 'string' && /^\/\* hooks\.js - deterministic order/.test(c);
const USES = /\bhooks\.(?:config|phone|whatsapp|order|fmt|i18n|ui|events)\b/;

let cached;
export function loadPackHooks() {
    if (cached !== undefined) return cached;
    try { cached = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', HOOKS_FILE), 'utf8'); } catch { cached = null; }
    return cached;
}

/** True when app code (not the hooks file itself) calls the hooks API. */
export function usesHooks(files) {
    return Object.entries(files).some(([p, c]) => TEXT_FILE.test(p) && !isHooksFile(p) && typeof c === 'string' && USES.test(c));
}

/**
 * Returns a copy of files. When the flag is on and the app uses the hooks API, the real hooks.js is added and any model-written one is
 * replaced. An app that does not call hooks.* is left alone (hooks.js is a generic name: only apps that use the API are touched).
 * pack.config.js is never created here: the platform writes it (a later step).
 */
export function injectHooks(files, { hooks, enabled }) {
    const out = { ...files };
    if (enabled && hooks && usesHooks(out)) out[HOOKS_FILE] = hooks;
    return out;
}

/**
 * For an edit: the platform-owned files of a project (pack.config.js, and hooks.js of any version) are taken out of what the model sees and
 * what is checked, by name, and the parsed config is returned so the edit is checked against the project's real owner number. hooks.js is
 * added back at the current version when the app still uses it. Returns the same object when there is nothing to take out; a hooks.js
 * that is not ours (a different first line) stays.
 */
export function splitPlatformFiles(files, { enabled }) {
    if (!enabled || !files) return { files, config: undefined };
    const hasConfig = typeof files[CONFIG_FILE] === 'string';
    const hasHooks = isPlatformHooks(files[HOOKS_FILE]);
    if (!hasConfig && !hasHooks) return { files, config: undefined };
    const { [CONFIG_FILE]: configText, [HOOKS_FILE]: hooksText, ...rest } = files;
    const parsed = hasConfig ? parsePackConfig(configText) : null;
    const out = { ...rest };
    if (typeof hooksText === 'string' && !hasHooks) out[HOOKS_FILE] = hooksText;
    return { files: out, config: parsed && parsed.ok ? parsed.config : undefined };
}

/** The flag: exactly "true" in the environment, and hooks.js must have been found. Anything else (unset, "1", "TRUE", " true") is off. */
export const packFlagOn = (env, hooks) => !!env && env.PACK_HOOKS_ENABLED === 'true' && !!hooks;

/** pack.config.js is `window.PACK_CONFIG = <JSON>;` and nothing else, so it can be read without running it. */
export function parsePackConfig(text) {
    if (typeof text !== 'string') return { ok: false, problem: 'missing' };
    const m = /^\s*(?:window\.)?PACK_CONFIG\s*=\s*([\s\S]*?)\s*;?\s*$/.exec(text);
    if (!m) return { ok: false, problem: 'it must be exactly window.PACK_CONFIG = <JSON>;' };
    let config;
    try { config = JSON.parse(m[1]); } catch { return { ok: false, problem: 'the value is not valid JSON' }; }
    if (!config || typeof config !== 'object' || Array.isArray(config)) return { ok: false, problem: 'the value must be a JSON object' };
    return { ok: true, config };
}

export function renderPackConfig(config) {
    return `window.PACK_CONFIG = ${JSON.stringify(config)};\n`;
}

let script = null;
let scriptSrc = null;
/** Runs the real hooks.js in an empty vm context (one implementation of the normaliser, shared by the runtime and the checks). */
function hooksContext(windowProps, src) {
    if (scriptSrc !== src) { script = new vm.Script(src, { filename: HOOKS_FILE }); scriptSrc = src; }
    const ctx = vm.createContext({ window: windowProps, Intl, URL });
    script.runInContext(ctx, { timeout: 1000 });
    return ctx.window.hooks;
}

/** What hooks.config.owner() makes of a config. */
export function ownerFromConfig(config, src = loadPackHooks()) {
    if (!src) return null;
    const hooks = hooksContext({ PACK_CONFIG: JSON.parse(JSON.stringify(config)) }, src);
    return JSON.parse(JSON.stringify(hooks.config.owner()));
}

let normalizer = null;
let normalizerSrc = null;
const phoneCache = new Map();
/** { digits, country, warnings } when `input` (written with a + or 00) is a valid number for a country the normaliser knows; null for anything else. hooks.js runs once; lookups are cached. */
export function phoneInfo(input, src = loadPackHooks()) {
    if (!src || typeof input !== 'string') return null;
    if (phoneCache.has(input)) return phoneCache.get(input);
    if (normalizerSrc !== src) { normalizer = hooksContext({}, src).phone.normalize; normalizerSrc = src; phoneCache.clear(); }
    const r = normalizer(input, null);
    const out = r.ok && r.country ? { digits: r.digits, country: r.country, warnings: Array.from(r.warnings) } : null;
    if (phoneCache.size > 2000) phoneCache.clear();
    phoneCache.set(input, out);
    return out;
}

export const HOOKS_RULES = `
## WhatsApp orders and shop contact (hooks.js)
WHEN TO USE: only when the app sends an order or a request to the shop owner on WhatsApp (a shop, a menu, a booking request). The platform provides hooks.js and pack.config.js; load them first in index.html: <script src="pack.config.js"></script> then <script src="hooks.js"></script> (never write either file).
- On the customer's tap: var r = hooks.order.send({ code: hooks.order.newCode(), lang: "es-419", locale: "es-MX", currency: "MXN", mode: "pickup", customer: { name: name }, items: [{ name: "Playera", qty: 2, unitMinor: 25000, options: ["Red"] }] }). lang is the shop owner's language (the message is written for the owner): en, es-419, pt-BR, hi, hi-Latn, id, ar or tr. Prices are whole numbers in minor units (25000 means 250.00; zero-decimal currencies have no decimals). For delivery add mode: "delivery", address and deliveryMinor; optional note and payment are short texts.
- hooks.order.send opens the shop owner's chat itself, or shows the customer a clear message and a copy button when the shop has no valid number. It returns { ok, mode, reason, message, text }: always check r.ok and keep the app usable when it is false.
- The shop owner's number is set by the platform (window.PACK_CONFIG). hooks.config.owner() returns { ok, digits } if the page must show it. NEVER write, invent, ask for, store or read the owner's number or any phone number in the page: no number in the code, no "shop settings" or "your phone" field for it, nothing in localStorage, and never use the customer's number as the recipient.
- NEVER write wa.me, api.whatsapp.com or whatsapp: links yourself. To let a person share a text such as a receipt use hooks.whatsapp.shareLink(text) (no number; the person picks the chat) and check .ok.
- Numbers and dates in the shop's language: hooks.fmt.money(minor, { currency, locale }), hooks.fmt.number(n, { locale }), hooks.fmt.date(date, { locale, timeZone }), hooks.fmt.plural(lang, n, { one, other }).
- Payments: the page can neither take nor confirm a payment. Show the owner's own payment instructions as plain text the owner typed, never a pay pop-up, a QR code you draw, a "payment successful" message or a "simulation" screen.
`;

export const withHooksRules = (rules, enabled) => (enabled ? `${rules}\n${HOOKS_RULES}` : rules);
