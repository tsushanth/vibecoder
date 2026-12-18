#!/usr/bin/env node
/**
 * VibeBuild next-step notifications: who would get one, and (only when every gate is open) sending them.
 *
 *   node scripts/next-step-notify.mjs                       DRY RUN (the default): prints who would get what and why others are skipped. No sends, no writes.
 *   node scripts/next-step-notify.mjs --simulate-days 7     the same, repeated for 7 days against an in-memory log: the first week at the current caps
 *   node scripts/next-step-notify.mjs --send                REAL SEND, only when all gates below are open
 *   node scripts/next-step-notify.mjs --auto                what the API's hourly sweep runs: a real send when every gate is open, else one line of counts
 *   node scripts/next-step-notify.mjs --wording             prints the fingerprint of the wording (for NEXT_STEPS_WORDING_OK) and exits
 *   node scripts/next-step-notify.mjs --visitors-wording    prints the fingerprint of the weekly visitor summary wording (for WEEKLY_VISITORS_WORDING_OK)
 *   node scripts/next-step-notify.mjs --autopilot-wording   prints the fingerprint of the Autopilot email wording (for AUTOPILOT_WORDING_OK)
 *
 * Third message type: Autopilot proposals (lib/nextStepNotify/autopilot.mjs), with its own gates (AUTOPILOT_ENABLED on; AUTOPILOT_WORDING_OK for
 * everyone, or the person on AUTOPILOT_ALLOWLIST before that approval). It never affects whether the other two send.
 *
 * Second message type: the weekly visitor summary (lib/nextStepNotify/weeklyVisitors.mjs). Planned in every run and shown in the dry run;
 * it sends only when the shared gates (3, 4, 6, 7 below) are open AND WEEKLY_VISITORS_ENABLED=true (or a start time that has passed) AND WEEKLY_VISITORS_WORDING_OK equals its
 * own fingerprint AND migration 20261217000000 is applied. Its gates never affect the next-step notices, and the reverse: with the summary
 * gates closed the next-step send behaves exactly as before. Android push for the summary only from WEEKLY_VISITORS_PUSH_MIN_VERSION.
 *
 * Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (a read-only key is enough for the dry run). Options: --limit N (per run), --daily-cap N,
 * --push-min-version X.Y.Z (Android app version that handles the notice; default 2.7.17, "none" = no Android push), --assume-email (dry run as if email were on), --any-hour (ignore the usual-building-hours
 * check), --suppression-hashes FILE (20-hex prefixes of sha256(lower(trim(email))), comma or line separated), --json.
 *
 * Gates for --send (any closed gate stops the run before a single send, exit 3, and says which):
 *   1. the --send (or --auto) flag; 2. NEXT_STEPS_NOTIFY_ENABLED=true or an ISO start time that has passed; 3. none of STOP, STOPPED, PAUSE, OFF in the state folder
 *   (NEXT_STEPS_NOTIFY_DIR, default ~/.vibebuild-nextsteps-notify; checked again before every send); 4. NEXT_STEPS_TOKEN_SECRET set;
 *   5. the wording fingerprint equals APPROVED_WORDING_HASH (or NEXT_STEPS_WORDING_OK when set); 6. (removed: the footer address has a default);
 *   7. while email is on (RESEND_API_KEY), a suppression list was loaded (SUPPRESSION_SUPABASE_URL + SUPPRESSION_SUPABASE_SERVICE_KEY, or --suppression-hashes); 8. migration
 *   20261208000000 applied; 9. today's total (all runs) under the daily cap. Email needs RESEND_API_KEY; Android push needs
 *   FCM_SERVICE_ACCOUNT_JSON; iPhone push needs APNS_PRIVATE_KEY. No model call is made anywhere.
 *
 * Output never contains an email address, a token, an id (people and projects appear as 8-character salted hashes) or any app text.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { DEFAULT_POLICY, SKIP, DEFAULT_PUSH_MIN_VERSION, sendWindow } from './lib/nextStepNotify/policy.mjs';
import { planRun, simulate } from './lib/nextStepNotify/plan.mjs';
import { supabaseStore } from './lib/nextStepNotify/store.mjs';
import { deliverOne, resendSender } from './lib/nextStepNotify/deliver.mjs';
import { wordingHash, APPROVED_WORDING_HASH } from './lib/nextStepNotify/wording.mjs';
import { VISITORS_POLICY, VISITORS_SKIP, KIND as VISITORS_KIND, planVisitors, deliverVisitors, visitorsGates, visitorsWordingHash } from './lib/nextStepNotify/weeklyVisitors.mjs';
import { KIND as AUTOPILOT_KIND, AUTOPILOT_SKIP, planAutopilot, deliverAutopilot, autopilotGates, autopilotWordingHash } from './lib/nextStepNotify/autopilot.mjs';
import { loadSuppressions } from './lib/unsubscribe.mjs';
import { tokensConfigured } from '../lib/nextStepToken.js';
import { createAppEvents } from '../lib/appEvents.js';

const STOP_FILES = ['STOP', 'STOPPED', 'PAUSE', 'OFF'];
const SALT = 'nsnotify1';
const hid = (id) => createHash('sha256').update(`${SALT}|${id}`).digest('hex').slice(0, 8);

export function parseArgs(argv) {
    const a = { send: false, auto: false, json: false, anyHour: false, wording: false, visitorsWording: false, simulateDays: 0, assumeEmail: false };
    for (let i = 0; i < argv.length; i++) {
        const k = argv[i]; const v = () => argv[++i];
        if (k === '--send') a.send = true;
        else if (k === '--auto') a.auto = true;
        else if (k === '--assume-email') a.assumeEmail = true;
        else if (k === '--json') a.json = true;
        else if (k === '--any-hour') a.anyHour = true;
        else if (k === '--wording') a.wording = true;
        else if (k === '--visitors-wording') a.visitorsWording = true;
        else if (k === '--autopilot-wording') a.autopilotWording = true;
        else if (k === '--simulate-days') a.simulateDays = Math.max(1, Math.min(30, Number(v()) || 7));
        else if (k === '--limit') a.limit = Number(v());
        else if (k === '--daily-cap') a.dailyCap = Number(v());
        else if (k === '--push-min-version') a.pushMinVersion = v();
        else if (k === '--suppression-hashes') a.suppressionHashes = v();
        else throw new Error(`unknown option ${k}`);
    }
    return a;
}

export const stateDir = (env = process.env) => env.NEXT_STEPS_NOTIFY_DIR || path.join(os.homedir(), '.vibebuild-nextsteps-notify');
export const stopFile = (env = process.env) => STOP_FILES.map((f) => path.join(stateDir(env), f)).find((f) => fs.existsSync(f)) || null;

/** The list of closed gates for a real send, as plain sentences. Empty when every gate is open. */
export function closedGates({ args, env, wording = wordingHash(), schema, suppressionLoaded, sentToday, dailyCap, emailEnabled = true, now = Date.now() }) {
    const g = [];
    if (!args.send && !args.auto) g.push('the --send flag is not given');
    const win = sendWindow(env.NEXT_STEPS_NOTIFY_ENABLED, now);
    if (!win.allowed) g.push(win.startsAt ? `NEXT_STEPS_NOTIFY_ENABLED starts sending at ${new Date(win.startsAt).toISOString()}` : 'NEXT_STEPS_NOTIFY_ENABLED is not "true" or a start time');
    const stop = stopFile(env); if (stop) g.push(`a stop file exists (${path.basename(stop)})`);
    if (!tokensConfigured(env)) g.push('NEXT_STEPS_TOKEN_SECRET is missing or too short');
    if ((env.NEXT_STEPS_WORDING_OK || APPROVED_WORDING_HASH) !== wording) g.push('the wording fingerprint does not match the approved one (APPROVED_WORDING_HASH / NEXT_STEPS_WORDING_OK): the owner has not approved this text');
    if (emailEnabled && !suppressionLoaded) g.push('no suppression list was loaded (needed while email is on)');
    if (schema && !(schema.userColumn && schema.projectColumn && schema.logTable)) g.push('the migration 20261208000000 is not applied');
    if (sentToday >= dailyCap) g.push(`the daily cap (${dailyCap}) is already used today`);
    return g;
}

async function loadSuppressionCheck(args, env) {
    const emails = new Set(); const hashes = new Set(); let loaded = false;
    if (args.suppressionHashes) {
        for (const h of fs.readFileSync(args.suppressionHashes, 'utf8').split(/[\s,]+/)) if (/^[0-9a-f]{20}$/.test(h)) hashes.add(h);
        loaded = loaded || hashes.size > 0;
    }
    if (env.SUPPRESSION_SUPABASE_URL && env.SUPPRESSION_SUPABASE_SERVICE_KEY) {
        for (const e of await loadSuppressions({ supabaseUrl: env.SUPPRESSION_SUPABASE_URL, serviceKey: env.SUPPRESSION_SUPABASE_SERVICE_KEY })) emails.add(e);
        loaded = true; // an empty table read successfully is still a list
    }
    const isSuppressed = (email) => {
        const e = String(email || '').trim().toLowerCase();
        return emails.has(e) || hashes.has(createHash('sha256').update(e).digest('hex').slice(0, 20));
    };
    return { isSuppressed, loaded, size: emails.size + hashes.size };
}

const tally = (o, names = SKIP) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => `  ${String(n).padStart(5)}  ${names[k] || k}`).join('\n') || '  (none)';

/** Gates every message type shares (stop files, token secret, postal address, suppression list, the send flag). */
export function sharedGates({ args, env, suppressionLoaded, emailEnabled = true }) {
    const g = [];
    if (!args.send && !args.auto) g.push('the --send flag is not given');
    const stop = stopFile(env); if (stop) g.push(`a stop file exists (${path.basename(stop)})`);
    if (!tokensConfigured(env)) g.push('NEXT_STEPS_TOKEN_SECRET is missing or too short');
    if (emailEnabled && !suppressionLoaded) g.push('no suppression list was loaded (needed while email is on)');
    return g;
}

function summarizeVisitors(v) {
    const sends = v.decisions.filter((d) => d.decision === 'send');
    return {
        people: v.decisions.length, wouldSend: sends.length, channels: v.channels, skipped: v.users,
        lines: sends.map((d) => ({ person: hid(d.userId), apps: d.apps.length, visits: d.total, previous: d.previous, channel: d.pushKind })),
    };
}

/** `deps` is for tests: { store, senders: { fcm, apns, email }, sleep }. */
export async function main(argv = process.argv.slice(2), env = process.env, out = console.log, deps = {}) {
    const args = parseArgs(argv);
    const wording = wordingHash();
    if (args.wording) { out(wording); return 0; }
    if (args.visitorsWording) { out(visitorsWordingHash()); return 0; }
    if (args.autopilotWording) { out(autopilotWordingHash()); return 0; }
    if (!deps.store && (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)) { out('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.'); return 2; }

    const policy = { ...DEFAULT_POLICY, ...(args.limit > 0 && { perRunLimit: args.limit }), ...(args.dailyCap > 0 && { dailyCap: args.dailyCap }) };
    let sending = args.send;
    const client = deps.store ? null : createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const store = deps.store || supabaseStore(client, { readOnly: !(sending || args.auto) });
    const now = Date.now();
    const rawMin = args.pushMinVersion || env.NEXT_STEPS_PUSH_MIN_VERSION || DEFAULT_PUSH_MIN_VERSION;
    const pushMinVersion = /^none$/i.test(rawMin) ? undefined : rawMin; // "none" = no Android push
    const emailEnabled = args.assumeEmail || Boolean(deps.senders ? deps.senders.email : env.RESEND_API_KEY);
    const sup = await loadSuppressionCheck(args, env);
    const schema = await store.schema();
    const midnight = new Date(now); midnight.setUTCHours(0, 0, 0, 0);
    const sentToday = schema.logTable ? await store.countSince(midnight.toISOString(), 'next_step') : 0;
    const visitorsToday = schema.logTable && schema.kindColumn ? await store.countSince(midnight.toISOString(), VISITORS_KIND) : 0;
    const visitorsClosed = (args.send || args.auto) ? [...sharedGates({ args, env, suppressionLoaded: sup.loaded, emailEnabled }), ...visitorsGates({ env, schema, sentToday: visitorsToday, now })] : ['dry run'];
    // Third type: Autopilot proposals (lib/nextStepNotify/autopilot.mjs). Own gates; never affects the other two.
    const autopilotToday = schema.logTable && schema.kindColumn ? await store.countSince(midnight.toISOString(), AUTOPILOT_KIND) : 0;
    const autopilotClosed = (args.send || args.auto) ? [...sharedGates({ args, env, suppressionLoaded: sup.loaded, emailEnabled }), ...autopilotGates({ env, schema })] : ['dry run'];
    const autopilotWordingOk = env.AUTOPILOT_WORDING_OK === autopilotWordingHash();

    let closed = [];
    let nextStepsOpen = true; // a dry run plans the next-step notices to report them
    if (args.send) {
        closed = closedGates({ args, env, wording, schema, suppressionLoaded: sup.loaded, sentToday, dailyCap: policy.dailyCap, emailEnabled, now });
        nextStepsOpen = closed.length === 0;
        if (!nextStepsOpen && visitorsClosed.length && autopilotClosed.length) {
            out(`NOT SENDING. Closed gates:\n${closed.map((x) => `  - ${x}`).join('\n')}\nWeekly visitor summary, closed gates:\n${visitorsClosed.map((x) => `  - ${x}`).join('\n')}`);
            return 3;
        }
        if (!nextStepsOpen) out(`Next-step notices NOT sent. Closed gates:\n${closed.map((x) => `  - ${x}`).join('\n')}`);
        if (visitorsClosed.length) out(`Weekly visitor summary NOT sent. Closed gates:\n${visitorsClosed.map((x) => `  - ${x}`).join('\n')}`);
    } else if (args.auto) {
        // the API's hourly run: a real send when either message type has every gate open, else a dry run that logs counts
        closed = closedGates({ args, env, wording, schema, suppressionLoaded: sup.loaded, sentToday, dailyCap: policy.dailyCap, emailEnabled, now });
        if (!closed.length || !visitorsClosed.length || !autopilotClosed.length) { sending = true; nextStepsOpen = closed.length === 0; }
    }

    const common = { store, now, policy, isSuppressed: sup.isSuppressed, pushMinVersion, respectWindow: !args.anyHour, emailEnabled };
    const res = nextStepsOpen ? await planRun({ ...common, alreadyToday: sentToday }) : { decisions: [], users: {}, projects: {}, channels: { push_android: 0, push_ios: 0, email: 0 } };
    const sends = res.decisions.filter((d) => d.decision === 'send');
    const visitorsPushMin = env.WEEKLY_VISITORS_PUSH_MIN_VERSION || undefined;
    const planV = () => planVisitors({ store, now, policy: { ...VISITORS_POLICY, ...(args.limit > 0 && { perRunLimit: args.limit }) }, isSuppressed: sup.isSuppressed, pushMinVersion: visitorsPushMin,
        respectWindow: !args.anyHour, alreadyToday: visitorsToday, excludeUsers: new Set(sends.map((d) => d.userId)) });
    // Dry run: plan both now. Send: the summary is planned AFTER the next-step sends, from the log as it then stands.
    const visitors = sending ? null : await planV();
    const report = {
        mode: sending ? 'SEND' : 'DRY RUN (nothing is sent or written)',
        wordingFingerprint: wording, wordingApproved: (env.NEXT_STEPS_WORDING_OK || APPROVED_WORDING_HASH) === wording, emailEnabled, closedGates: closed, schema, suppressionEntries: sup.size, pushMinVersion: pushMinVersion || null, sentToday, policy,
        people: res.decisions.length, wouldSend: sends.length, channels: res.channels, skippedByPerson: res.users, skippedByProject: res.projects,
        lines: sends.map((d) => ({ person: hid(d.userId), project: hid(d.projectId), channel: d.pushKind, ideas: d.ideas.map((i) => i.id), ignoredStreak: d.ignoredStreak })),
        ...(visitors && { weeklyVisitors: summarizeVisitors(visitors) }),
    };
    if (args.simulateDays) report.simulation = await simulate({ ...common, days: args.simulateDays });

    if (!sending) {
        if (args.auto) { // the API's hourly run: counts only, one line, never a person or project hash
            out(`[next-step-notify] dry run (${closed.join('; ') || 'no gate closed'}): people ${report.people}, would notify ${sends.length} (push android ${res.channels.push_android}, email ${res.channels.email}); skipped ${JSON.stringify(res.users)}`);
            return 0;
        }
        if (args.json) out(JSON.stringify(report, null, 1));
        else {
            out(`${report.mode}\nwording fingerprint ${wording}; migration: ${schema.userColumn && schema.projectColumn && schema.logTable ? 'applied' : 'NOT applied'}; suppression entries: ${sup.size}; android push from version: ${pushMinVersion || 'none (no Android push)'}`);
            out(`people with a finished app in the last ${policy.projectWindowDays} days: ${report.people}; would be notified now: ${sends.length} (push android ${res.channels.push_android}, push ios ${res.channels.push_ios}, email ${res.channels.email})`);
            out(`why people are skipped:\n${tally(res.users)}\nwhy individual projects were passed over:\n${tally(res.projects)}`);
            for (const l of report.lines) out(`  would send  person ${l.person}  project ${l.project}  via ${l.channel}  ideas ${l.ideas.join(',')}`);
            const v = report.weeklyVisitors;
            out(`weekly visitor summary (wording fingerprint ${visitorsWordingHash()}; ${sendWindow(env.WEEKLY_VISITORS_ENABLED, Date.now()).allowed ? 'enabled' : 'NOT enabled'}; migration 20261217000000: ${schema.kindColumn ? 'applied' : 'NOT applied'}): people with visits in the last 7 days ${v.people}; would be sent now ${v.wouldSend} (push android ${v.channels.push_android}, email ${v.channels.email})`);
            out(`why people are skipped for the summary:\n${tally(v.skipped, VISITORS_SKIP)}`);
            for (const l of v.lines) out(`  would send summary  person ${l.person}  apps ${l.apps}  visits ${l.visits} (week before ${l.previous})  via ${l.channel}`);
            const ap = await planAutopilot({ store, now, env, isSuppressed: sup.isSuppressed, wordingApproved: autopilotWordingOk, emailEnabled, alreadyToday: autopilotToday });
            out(`autopilot notices (email wording fingerprint ${autopilotWordingHash()}; ${autopilotWordingOk ? 'approved' : 'NOT approved: allowlisted accounts only'}): would send ${ap.decisions.filter((d) => d.decision === 'send').length} (push android ${ap.channels.push_android}, email ${ap.channels.email})\n${tally(ap.users, AUTOPILOT_SKIP)}`);
            if (report.simulation) out(`first ${report.simulation.days} days at these caps (no one opens anything): ${report.simulation.people} people, ${report.simulation.projects} projects; push android ${report.simulation.channels.push_android}, push ios ${report.simulation.channels.push_ios}, email ${report.simulation.channels.email}; per day ${report.simulation.perDay.map((d) => d.sends).join(', ')}`);
        }
        return 0;
    }

    // ---- real send: every gate was open at the start; the stop files are read again before each send -------------------------------------
    let { fcm, apns: sendApns, email } = deps.senders || {};
    if (!deps.senders) {
        const push = await import('../services/pushService.js');
        fcm = push.createFcmSender({ serviceAccount: push.parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON) });
        sendApns = push.sendAPNsPush;
        email = env.RESEND_API_KEY ? resendSender({ apiKey: env.RESEND_API_KEY, from: env.NEXT_STEPS_MAIL_FROM || 'VibeBuild <vibebuild@send.kreativekoala.llc>' }) : null;
    }
    const events = client ? createAppEvents({ getClient: () => client }) : undefined;
    const users = await store.users([...new Set(sends.map((d) => d.userId))]);
    const apnsTokens = await store.apns([...new Set(sends.map((d) => d.userId))]);
    fs.mkdirSync(stateDir(env), { recursive: true });
    const ledger = path.join(stateDir(env), 'sends.jsonl');
    const done = { sent: 0, failed: 0, duplicate: 0, error: 0 };
    for (const d of sends) {
        if (stopFile(env)) { out('Stop file appeared; ending the run.'); break; }
        if (d.pushKind === 'email' && !email) { done.error++; continue; }
        const u = users.get(d.userId);
        const r = await deliverOne({ decision: d, contact: { email: u?.email, fcmToken: u?.fcm_token, apnsToken: apnsTokens.get(d.userId) }, store, events, now: Date.now(), env,
            senders: { fcm, apns: sendApns, email } });
        done[r.status] = (done[r.status] || 0) + 1;
        fs.appendFileSync(ledger, `${JSON.stringify({ at: new Date().toISOString(), person: hid(d.userId), project: hid(d.projectId), channel: d.pushKind, status: r.status, detail: r.detail })}\n`);
        await (deps.sleep || ((ms) => new Promise((res) => setTimeout(res, ms))))(1500 + Math.floor(Math.random() * 2500)); // jitter between sends
    }
    out(`SEND finished: ${JSON.stringify(done)}; skipped ${res.decisions.length - sends.length}`);

    // ---- weekly visitor summary: only with its own gates open; planned from the log after the next-step sends above ----------------------
    const vdone = { sent: 0, failed: 0, duplicate: 0, error: 0 };
    if (!visitorsClosed.length && !stopFile(env)) {
        const vplan = await planV();
        const vsends = vplan.decisions.filter((d) => d.decision === 'send');
        const vusers = await store.users([...new Set(vsends.map((d) => d.userId))]);
        for (const d of vsends) {
            if (stopFile(env)) { out('Stop file appeared; ending the run.'); break; }
            if (d.pushKind === 'email' && !email) { vdone.error++; continue; }
            const u = vusers.get(d.userId);
            const r = await deliverVisitors({ decision: d, contact: { email: u?.email, fcmToken: u?.fcm_token }, store, events, now: Date.now(), env, senders: { fcm, email } });
            vdone[r.status] = (vdone[r.status] || 0) + 1;
            fs.appendFileSync(ledger, `${JSON.stringify({ at: new Date().toISOString(), kind: VISITORS_KIND, person: hid(d.userId), project: hid(d.projectId), channel: d.pushKind, status: r.status, detail: r.detail })}\n`);
            await (deps.sleep || ((ms) => new Promise((res2) => setTimeout(res2, ms))))(1500 + Math.floor(Math.random() * 2500));
        }
        out(`SEND weekly visitor summary finished: ${JSON.stringify(vdone)}; skipped ${vplan.decisions.length - vsends.length}`);
    }
    // ---- Autopilot notices: only with their own gates open ---------------------------------------------------------------------------------
    const adone = { sent: 0, failed: 0, duplicate: 0, error: 0 };
    if (!autopilotClosed.length && !stopFile(env)) {
        const aplan = await planAutopilot({ store, now: Date.now(), env, isSuppressed: sup.isSuppressed, wordingApproved: autopilotWordingOk, emailEnabled, alreadyToday: autopilotToday });
        const asends = aplan.decisions.filter((d) => d.decision === 'send');
        const ausers = await store.users([...new Set(asends.map((d) => d.userId))]);
        for (const d of asends) {
            if (stopFile(env)) { out('Stop file appeared; ending the run.'); break; }
            if (d.pushKind === 'email' && !email) { adone.error++; continue; }
            const u = ausers.get(d.userId);
            const r = await deliverAutopilot({ decision: d, contact: { email: u?.email, fcmToken: u?.fcm_token }, store, events, now: Date.now(), env, senders: { fcm, email } });
            adone[r.status] = (adone[r.status] || 0) + 1;
            fs.appendFileSync(ledger, `${JSON.stringify({ at: new Date().toISOString(), kind: AUTOPILOT_KIND, person: hid(d.userId), project: hid(d.projectId), channel: d.pushKind, status: r.status, detail: r.detail })}\n`);
            await (deps.sleep || ((ms) => new Promise((res3) => setTimeout(res3, ms))))(1500 + Math.floor(Math.random() * 2500));
        }
        if (aplan.decisions.length) out(`SEND autopilot notices finished: ${JSON.stringify(adone)}; skipped ${JSON.stringify(aplan.users)}`);
    }
    return done.failed + done.error + vdone.failed + vdone.error + adone.failed + adone.error > 0 ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) main().then((c) => process.exit(c), (e) => { console.error(`next-step-notify failed: ${e?.message || 'error'}`); process.exit(1); });
