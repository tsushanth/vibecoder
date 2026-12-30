import { validApkHost, applyApkHost, applyCapacitorHost, applyVersionCode, exportVersionCode } from './lib/apk.js';
import { checkApk, checkPermissions } from './scripts/check-apk-permissions.mjs';
import { packageNameProblem, generateUploadKey, useCreatorKey, KeyInvalidError, verifyAab, applyTargetSdk, applyPackageName, buildReadme, zipFiles, manifestPermissionText, findMergedManifest, colonHex, PLAY_TARGET_SDK } from './lib/aab.js';
import { detectDeviceUse, applyManifestPermissions } from './lib/apkPermissions.js';
import { verifySigner } from './lib/apkSigner.js';
import 'dotenv/config';
/**
 * VibeCoder Worker — Single-Pass Build
 *
 * Claude gets the prompt and builds the entire app in one shot.
 * No multi-phase pipeline — just create, build, zip, return.
 */

import express from 'express';
import { spawn, execSync } from 'child_process';
import { makeGit, isCommitSha, isSafeId, isSafeRepoName, entryPath, InputError, scrub } from './lib/gitSafe.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import crypto from 'crypto';
import zlib from 'zlib';
import { checkBuildPathReady } from './brokerReady.js';
import { cliBuildsEnabled, cliSpawnOptions, CLI_DISABLED_ERROR } from './lib/cli.js';
import { OpenRouterClient, OpenAIDirectClient, ModelRouter, parseModelTimeouts, stallWatch } from './lib/llm.js';
import { generateApp, retryChange, CHANGE_SLOW_MS, CHANGE_TOO_LONG_MESSAGE, ranOutOfTime, modelsForTry } from './lib/generate.js';
import { changeEffort, speedSummary } from './lib/speed.js';
import { createDayLedger as createToolLoopLedger, generateOrLoop, toolLoopConfig } from './lib/toolloop.js';
import { makeEventLogger } from './lib/events.js';
import { checkSummary, filesForRun, fullChecks } from './lib/browsercheck.js';
import { forCheck } from './lib/autofix.js';
import { createStageTracker, postStage, progressUrlFor, stageStatus } from './lib/buildStage.js';
import { createStageReporter, progressTextOn } from './lib/progressText.js'; // Feature 4: app-specific progress lines
import { checkAndRepair, createDayLedger, loopConfig, loopOutcome } from './lib/checkloop.js';
import { readProject, writeFiles } from './lib/files.js';
import { makeOutcomeLogger } from './lib/outcome.js';
import { scrubSecrets } from './lib/scrub.js';
import { withKnowledge } from './lib/knowledge.js';
import { loadVibeSdk, loadVibeVerifySdk, injectSdk, withVibeRules } from './lib/vibe.js';
import { flagOn, withAuthCodeRules, withAuthGoogleRules } from './lib/sdkflags.js';
import { withPayHonestRules } from './lib/payhonest.js';
import { adminGuardOn, withAdminRules, withAdminCheck } from './lib/admincheck.js';
import { designOn, withDesignRules, injectPhotos } from './lib/design.js';
import { createBackendPlan } from './lib/backendplan.js';
import { createBuildExtras, extrasFlags } from './lib/buildextras.js';
import { withDeviceNote } from './lib/devicenotice.js';
import { inboxOn } from './lib/inbox.js';
import { nextStepsOn, nextStepsFor } from './lib/nextsteps.js';
import { HONEST_RULES_INBOX, withBestDefault } from './lib/collab.js';
import { loadPackHooks, injectHooks, withHooksRules, splitPlatformFiles, packFlagOn } from './lib/packhooks.js';
import { scanGenerated, allowedHostsFor, userMessageForCause } from './lib/scan.js';
import { requireSecret } from './lib/requireSecret.js';
import { isWorkerKey } from './lib/workerKey.js';
import { reportFailure, installCrashHandlers } from './lib/failureReporter.js';
import { deleteAppRepo } from './lib/githubRepo.js';
import { deliverCallback } from './lib/callback.js';
import { registerGameRoutes } from './lib/gameRoutes.js';
import { registerSlidesRoutes, slidesEnabled } from './lib/slides/routes.js';
import { buildDeck, newDeckMessage, editDeckMessage } from './lib/slides/build.js';
import { DECK_FILE, deckFromFiles } from './lib/slides/deck.js';
import { registerDashRoutes, dataDashEnabled } from './lib/dash/routes.js';
import { buildDash, newDashMessage, editDashMessage } from './lib/dash/build.js';
import { normalizeData, normalizeSpec, SPEC_FILE, DATA_FILE } from './lib/dash/dash.js';
import { applyQuickEdit, QUICK_LIMITS } from './lib/quickEdit.js';
import { createSlotTracker } from './lib/slots.js';
import { prepareImage, visionModelSet } from './lib/refimage.js';
import { aiImagesConfig, aiImagesFor, createImageLedger, withAiImageRules, withAiImageTurn, addAiImages, pictureNeed } from './lib/aiimages.js';

const app = express();
installCrashHandlers();
// 500/502/504 the worker returns itself (503 is the quota/readiness answer and has its own alerts). Stable message per route pattern.
app.use((req, res, next) => {
    res.on('finish', () => {
        if ([500, 502, 504].includes(res.statusCode) && req.route?.path) reportFailure(`worker:http_${res.statusCode}`, new Error(`HTTP ${res.statusCode} ${req.method} ${req.route.path}`));
    });
    next();
});
app.use(express.json({ limit: '50mb' }));

const PORT = process.env.WORKER_PORT || 3456;
const WORKER_SECRET = requireSecret('WORKER_SECRET');
const PROJECTS_DIR = path.join(os.homedir(), '.vibecoder-worker', 'projects');
const GITHUB_PAT = process.env.GITHUB_PAT || '';
const GITHUB_ORG = process.env.GITHUB_ORG || 'Kreative-Koala-LLC';

fs.mkdirSync(PROJECTS_DIR, { recursive: true });

// ============================================
// Direct generation (OpenRouter), behind a flag.
// DIRECT_PERCENT=0 (default) keeps every build on the Claude CLI exactly as before.
// ============================================
const OPENROUTER_BASE_URL = process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1';
const DIRECT_PERCENT = process.env.OPENROUTER_API_KEY ? Math.max(0, Math.min(100, parseInt(process.env.DIRECT_PERCENT || '0', 10) || 0)) : 0;
// A change does not start another model with less than this left before its deadline (#483): a whole new attempt cannot finish
// in less, and starting one only makes the person wait the full deadline for a failure. 0 turns it off.
const DIRECT_FALLBACK_MIN_MS = Math.max(0, parseInt(process.env.DIRECT_FALLBACK_MIN_MS || '150000', 10) || 0);
// The stall watch (lib/llm.js stallWatch) for changes the API marks stallWatch (CHANGE_STALL_WATCH there): STALL_FIRST_MS / STALL_IDLE_MS /
// STALL_RETRIES here, defaults 45 s / 30 s / 1. Bad values fall back to the defaults.
const STALL_WATCH = stallWatch({ firstMs: parseInt(process.env.STALL_FIRST_MS || '', 10), idleMs: parseInt(process.env.STALL_IDLE_MS || '', 10), retries: parseInt(process.env.STALL_RETRIES || '', 10) });
// A change whose models failed for provider reasons is tried once more only when this much of its deadline is left (lib/generate.js
// retryChange); default: the same as DIRECT_FALLBACK_MIN_MS (one full model call). CHANGE_RETRY=off turns the second try off.
const CHANGE_RETRY_MIN_MS = process.env.CHANGE_RETRY === 'off' ? Infinity : Math.max(0, parseInt(process.env.CHANGE_RETRY_MIN_MS || String(DIRECT_FALLBACK_MIN_MS || 150000), 10) || 0);
// deepseek before kimi (25 Dec 2026): with openai/* refused for the whole account (lib/llm.js ACCOUNT_REFUSAL), kimi led and timed out
// at 150 s on 17 of 38 changes that day (it spends the reply budget reasoning on large apps and comes back empty), leaving deepseek too
// little time. deepseek answered the same failing change in 18 s when asked first.
// openai-direct/ (lib/llm.js ModelRouter): the same luna straight from OpenAI with OPENAI_DIRECT_API_KEY (owner Yes 25 Dec), tried when the
// OpenRouter route is refused or failing. Without that key the route counts as open and is skipped, so the order is as before.
const DIRECT_MODELS = (process.env.DIRECT_MODELS || 'openai/gpt-5.6-luna,openai-direct/gpt-5.6-luna,deepseek/deepseek-v4-pro,moonshotai/kimi-k2.7-code').split(',').map((m) => m.trim()).filter(Boolean);
// Per-call time limit by model (26 Dec 2026). The client default is 150 s. On 25 Dec, with openai/* refused, 20 builds and changes failed
// after 8 minutes: deepseek was cut off at 150 s on 23 calls and kimi on 33, and a cut-off call starts again from nothing. deepseek
// finished in 72 s median but up to 149 s the next day, right at the limit, so it gets one longer call instead. "model=ms,model=ms".
const DIRECT_MODEL_TIMEOUTS = parseModelTimeouts(process.env.DIRECT_MODEL_TIMEOUTS ?? 'deepseek/deepseek-v4-pro=270000');
const openRouterLlm = process.env.OPENROUTER_API_KEY
    ? new OpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY, baseUrl: OPENROUTER_BASE_URL, dailyBudgetUsd: parseFloat(process.env.DIRECT_DAILY_BUDGET_USD || '5') })
    : null;
// one daily budget (DIRECT_DAILY_BUDGET_USD) across both routes
const openAiDirectLlm = openRouterLlm && process.env.OPENAI_DIRECT_API_KEY
    ? new OpenAIDirectClient({ apiKey: process.env.OPENAI_DIRECT_API_KEY, dailyBudgetUsd: openRouterLlm.dailyBudgetUsd, ledger: openRouterLlm.ledger })
    : null;
// One llm_call line per model call (route, model, ok, cost, tokens, time; never the prompt or reply). Set after logEvent exists below.
let onLlmCall = () => {};
const directLlm = openRouterLlm ? new ModelRouter({ openrouter: openRouterLlm, openai: openAiDirectLlm, onCall: (f) => onLlmCall(f) }) : null;
// Test flag (worker secret required, like every build route): routeTest "skip-openrouter" treats the OpenRouter openai/* models as open for
// that one build, so the direct route can be checked live without touching production traffic.
const skipFor = (routeTest) => (routeTest === 'skip-openrouter' ? (m) => typeof m === 'string' && m.startsWith('openai/') : null);
const VISION_MODELS = visionModelSet();
// One small model call per build writes a plain line per real stage for this app, in the request's language (lib/progressText.js).
// Off unless PROGRESS_TEXT_ENABLED is exactly "true". PROGRESS_TEXT_MODEL picks the model (default: the first build model).
const PROGRESS_TEXT_ON = progressTextOn() && !!directLlm;
const logOutcome = makeOutcomeLogger({ file: process.env.OUTCOME_LOG || path.join(path.dirname(new URL(import.meta.url).pathname), 'outcomes.jsonl') });

// The vibe.js SDK (vibe.api / vibe.ai through the platform proxy). Off unless VIBE_PROXY_ENABLED is exactly "true": apps must not be told to call a proxy that is not live.
const VIBE_SDK = loadVibeSdk();
const VIBE_ON = process.env.VIBE_PROXY_ENABLED === 'true' && !!VIBE_SDK;
// Honest payments (lib/payhonest.js): the rules and the PH01..PH13 build checks, on whenever the proxy SDK is on. PAY_HONEST=off is the kill switch.
const PAY_HONEST_ON = VIBE_ON && process.env.PAY_HONEST !== 'off';
// vibe.verify (email checks, business-address finding): OFF unless VIBE_VERIFY_ENABLED is exactly "true" and the proxy is on. Teaches the generator and relaxes the static check; it does not turn the platform side on (VERIFY_ENABLED on vibe-proxy does).
const VERIFY_SDK = loadVibeVerifySdk();
const VERIFY_ON = VIBE_ON && process.env.VIBE_VERIFY_ENABLED === 'true' && !!VERIFY_SDK;

// hooks.js (WhatsApp order link that can only go to the shop owner's configured number, phone normaliser, formatting) and its static checks.
// Off unless PACK_HOOKS_ENABLED is exactly "true": with it off every build is exactly as before.
const PACK_HOOKS = loadPackHooks();
const PACK_ON = packFlagOn(process.env, PACK_HOOKS);

// Rules that stop a generated app from saying something happened when it did not (lib/collab.js). Off unless exactly "true".
const HONEST_ON = process.env.HONEST_RULES_ENABLED === 'true';
// Rules and a browser check against broken values on screen (NaN, Invalid Date). Off unless exactly "true".
const SCREEN_ON = process.env.SCREEN_CHECKS_ENABLED === 'true';
// Sign-in by emailed code in generated apps (lib/sdkflags.js): the code calls in the SDK and the rules that teach them. Off unless
// exactly "true"; the platform proxy has a switch of its own.
const AUTH_CODE_ON = VIBE_ON && flagOn(process.env, 'AUTH_CODE_ENABLED');
// "Continue with Google" in generated apps (lib/sdkflags.js, docs/google-sign-in.md). Off unless exactly "true"; turn it on only after the
// proxy's GOOGLE_AUTH_ENABLED, or the button leads to a 404.
const AUTH_GOOGLE_ON = VIBE_ON && flagOn(process.env, 'AUTH_GOOGLE_ENABLED');
// The app maker's role (vibe.auth.isMaker, maker_write tables); the proxy's MAKER_ROLE_ENABLED must be on too. Off unless exactly "true".
const MAKER_ON = VIBE_ON && flagOn(process.env, 'MAKER_ROLE_ENABLED');
// No admin view open to visitors (lib/admincheck.js): rules plus a soft check. Off unless ADMIN_GUARD_ENABLED is exactly "true".
const ADMIN_ON = VIBE_ON && adminGuardOn();
// Brand name, hero, local photos, marked sample rows and idea chips for new builds (lib/design.js). Off unless DESIGN_RULES_ENABLED is exactly "true".
const DESIGN_ON = designOn();
// Pictures made for a new app through OpenRouter's image models (lib/aiimages.js): at most $1 a day in total, 3 per build, 6 per user a day,
// a placeholder whenever one cannot be made. Off unless AI_IMAGES_ENABLED is exactly "true".
const AI_IMAGES = aiImagesConfig();
const AI_IMAGES_LEDGER = createImageLedger({ file: process.env.AI_IMAGES_LEDGER || path.join(path.dirname(new URL(import.meta.url).pathname), 'ai-images-ledger.json'), config: AI_IMAGES });
// A request that asks for accounts or saved data is built on the platform's sign-in and tables, and the generated schema is held
// to a floor (lib/backendplan.js). Off unless exactly "true": it can add a repair call to those builds.
const BACKEND_RULES_ON = process.env.BACKEND_RULES_ENABLED === 'true';
// The "inbox" access level (lib/inbox.js): a table people send things into for the person who made the app, read by them in the dashboard only.
// Off unless exactly "true"; the platform proxy has a switch of its own.
const INBOX_ON = VIBE_ON && inboxOn();

// Up to 3 next-step suggestions and a one-line summary with a finished build or change (lib/nextsteps.js): no model call, no cost, chosen from
// what the app is and has. Off unless exactly "true"; the API also has to ask per request (body.nextSteps === true).
const NEXT_STEPS_ON = nextStepsOn();
// The suggestions for the app now in `dir`; empty on any failure, so a build never waits on or fails because of them.
function nextStepsOf(dir, { requested, request, notes }) {
    if (!NEXT_STEPS_ON || requested !== true) return {};
    try {
        const p = readProject(dir, { maxBytes: 600000 });
        return nextStepsFor({ on: NEXT_STEPS_ON, requested, files: p.files, request, notes });
    } catch { return {}; }
}

// A change is asked for as search-and-replace edit blocks instead of whole files (lib/edits.js); a reply whose edits do not apply gets one
// retry asking for whole files. Off unless exactly "true".
const EDIT_CHANGES_ON = process.env.EDIT_CHANGES_ENABLED === 'true';

// A change starts from what an automatic run of the current app finds, and a problem report is diagnosed. Off unless exactly "true".
const DIAGNOSE_ON = process.env.DIAGNOSE_EDITS_ENABLED === 'true';

// After a build passes its checks: a checklist of what was asked is run in the browser and failures get one repair
// (lib/checkloop.js), within limits of its own on money and time. Off unless CHECK_LOOP_ENABLED is exactly "true": it adds
// model calls to every build.
const CHECK_LOOP = loopConfig();
const CHECK_LOOP_LEDGER = createDayLedger();

// A change is made by a bounded tool loop (read, search, edit, run the checks, finish; lib/toolloop.js) instead of one call that carries the whole
// project, and a project over the 120 KB limit can be changed. Any failure or limit falls back to the path used before it. Off unless exactly "true".
const TOOL_LOOP = toolLoopConfig();
const TOOL_LOOP_LEDGER = createToolLoopLedger();
const logEvent = makeEventLogger({ file: process.env.OUTCOME_LOG || path.join(path.dirname(new URL(import.meta.url).pathname), 'outcomes.jsonl') });
onLlmCall = (f) => logEvent('llm_call', f);

function useDirect(routeTest = null) {
    if (routeTest && directLlm) return true; // a route test is a direct build by definition
    return !!directLlm && DIRECT_PERCENT > 0 && Math.random() * 100 < DIRECT_PERCENT;
}

// Slides (SLIDES_MODE_ENABLED, lib/slides/): the model writes deck.json, the page is rendered from it. No question, no notes, no checks:
// the page is the same fixed template every time and every field is escaped. kind 'generate' (prompt, outline, source) or 'tweak' (change).
const SLIDES_ON = slidesEnabled();
async function runSlides({ kind, prompt, outline = null, source = null, projectDir, requestId = null }) {
    const safe = (t) => (t ? scrubSecrets(String(t)).text : t);
    let message;
    if (kind === 'tweak') {
        const deck = deckFromFiles(readProject(projectDir).files);
        if (!deck) return { success: false, cause: 'no_files', error: 'deck.json missing or unreadable' };
        message = editDeckMessage({ deck, change: safe(prompt) });
    } else {
        message = newDeckMessage({ prompt: safe(prompt), outline: Array.isArray(outline) ? outline.map(safe) : null, source: safe(source) });
    }
    const r = await buildDeck({ llm: directLlm.view({ fields: { requestId, kind: `slides_${kind}` } }), models: DIRECT_MODELS, message, timeouts: DIRECT_MODEL_TIMEOUTS, deadlineMs: parseInt(process.env.DIRECT_DEADLINE_MS || '480000', 10) });
    if (!r.ok) return { success: false, cause: r.cause === 'invalid_deck' ? 'check_failed' : r.cause, costUsd: r.costUsd, attempts: r.attempts };
    writeFiles(projectDir, r.files);
    console.log(`[${requestId}] slides ${kind}: ${r.deck.slides.length} slides, model ${r.model}, $${(r.costUsd || 0).toFixed(4)}`);
    return { success: true, slides: true, model: r.model, attempts: r.attempts, costUsd: r.costUsd };
}

// Dashboards (DATA_DASH_ENABLED, lib/dash/): the rows come from the API already parsed and are stored as data.json; the model sees only
// their profile and writes dashboard.json; the page is rendered from both. kind 'generate' (prompt, data) or 'tweak' (change).
const DASH_ON = dataDashEnabled();
async function runDash({ kind, prompt, data = null, projectDir, requestId = null }) {
    const safe = (t) => (t ? scrubSecrets(String(t)).text : t);
    let message, rows;
    if (kind === 'tweak') {
        let raw = null;
        try { rows = normalizeData(JSON.parse(fs.readFileSync(path.join(projectDir, DATA_FILE), 'utf8'))); raw = JSON.parse(fs.readFileSync(path.join(projectDir, SPEC_FILE), 'utf8')); } catch { rows = null; }
        const spec = rows?.ok ? normalizeSpec(raw, rows.data.columns)?.spec : null;
        if (!spec) return { success: false, cause: 'no_files', error: 'dashboard.json or data.json missing or unreadable' };
        message = editDashMessage({ spec, data: rows.data, change: safe(prompt) });
    } else {
        rows = normalizeData(data);
        if (!rows.ok) return { success: false, cause: 'bad_data', error: rows.code };
        message = newDashMessage({ prompt: safe(prompt), data: rows.data });
    }
    const r = await buildDash({ llm: directLlm.view({ fields: { requestId, kind: `dash_${kind}` } }), models: DIRECT_MODELS, message, data: rows.data, timeouts: DIRECT_MODEL_TIMEOUTS, deadlineMs: parseInt(process.env.DIRECT_DEADLINE_MS || '480000', 10) });
    if (!r.ok) return { success: false, cause: r.cause === 'invalid_spec' ? 'check_failed' : r.cause, costUsd: r.costUsd, attempts: r.attempts };
    writeFiles(projectDir, r.files);
    console.log(`[${requestId}] dashboard ${kind}: ${rows.data.rows.length} rows, ${r.spec.charts.length} charts, ${r.spec.kpis.length} kpis (${r.dropped} dropped), model ${r.model}, $${(r.costUsd || 0).toFixed(4)}`);
    return { success: true, dash: true, charts: r.spec.charts.length, model: r.model, attempts: r.attempts, costUsd: r.costUsd };
}

async function runDirect({ kind, prompt, projectDir, projectId, referenceImage = null, ask = false, open = false, notes = false, answer = false, nochange = false, words = null, requestId = null, stages = null, knowledge = null, userId = null, routeTest = null, bestDefault = false, retryAttempt = 0, effort = null, editRepairs = false, stallWatch = false }) {
    if (bestDefault) ask = false; // go ahead with the best default (lib/collab.js BEST_DEFAULT_RULES): nothing is asked before building
    const MODELS = modelsForTry(DIRECT_MODELS, retryAttempt); // an automatic retry from the API starts with another model
    let existing = null;
    let oversize = false; // over the whole-project limit: only the tool loop can take it
    let packConfig = null; // generation: there is no platform config; an edit is checked against the project's own
    if (kind !== 'generate') {
        const viaLoop = TOOL_LOOP.enabled && kind === 'tweak';
        const p = readProject(projectDir, viaLoop ? { maxBytes: TOOL_LOOP.maxProjectBytes } : undefined);
        if (p.tooLarge) return { success: false, cause: 'no_files', error: 'project too large for a direct edit' };
        oversize = p.bytes > 120000;
        const split = splitPlatformFiles(p.files, { enabled: PACK_ON });
        existing = split.files;
        packConfig = split.config ?? null;
    }
    // credentials pasted into a prompt must never reach a model provider or be copied into the app
    const { text: safePrompt, count: scrubbed } = scrubSecrets(prompt);
    // the picture the creator attached to a new app; `picture` records what happened to it (undefined when there was none)
    const prepared = (kind === 'generate' || kind === 'tweak') && typeof referenceImage === 'string' && referenceImage ? prepareImage(referenceImage) : null; // a change may carry one too (parity item 6); never written to disk or the repo
    if (prepared && !prepared.ok) console.warn(`[reference] picture not sent: ${prepared.reason}`);
    let diagnose = null;
    if (DIAGNOSE_ON && kind === 'tweak' && existing) {
        // no model call: the current files are loaded and their controls pressed; fails open like the build check
        // a schema the app keeps but no longer uses is left out, as in the build's own check: as a lead it told the model to remove
        // a file a change cannot delete, and the model emptied it instead, which failed the change (lib/autofix.js keptSchema)
        const now = await fullChecks(forCheck(existing, existing), { vibe: VIBE_ON, verify: VERIFY_ON, packs: PACK_ON, packConfig, screenValues: true }).catch(() => null);
        diagnose = now?.ok === false ? now.problems : [];
    }
    // shared apps, the maker's settings and the main-flow check (lib/buildextras.js); a value only the maker can give is asked for first
    const extras = createBuildExtras({ kind, words: scrubSecrets(words ?? prompt).text, ask, open, vibeOn: VIBE_ON, backendOn: BACKEND_RULES_ON });
    if (extras.question) return { success: true, question: extras.question, model: 'slots', attempts: 0, costUsd: 0, fixes: 0, scrubbed };
    const plan = createBackendPlan({ enabled: BACKEND_RULES_ON, vibeOn: VIBE_ON, inbox: INBOX_ON, kind, words: scrubSecrets(words ?? prompt).text, existing, ...extras.planOptions });
    const baseRules = withDesignRules(withAdminRules(withAuthGoogleRules(withAuthCodeRules(withPayHonestRules(withHooksRules(withVibeRules(CLAUDE_MD, VIBE_ON, { verify: VERIFY_ON, inbox: INBOX_ON }), PACK_ON), PAY_HONEST_ON), AUTH_CODE_ON), AUTH_GOOGLE_ON), { on: ADMIN_ON, maker: MAKER_ON }), DESIGN_ON && kind === 'generate');
    // honest payments: what the creator wrote (and the app already holds) is the only source of payment details a page may show (PH10)
    const payKnownText = PAY_HONEST_ON ? `${safePrompt}\n${existing ? Object.values(existing).filter((c) => typeof c === 'string').join('\n') : ''}` : '';
    const payChanged = (files) => (existing ? Object.keys(files).filter((p) => files[p] !== existing[p]) : undefined); // an edit: only what changed is judged
    // pictures made for a new app are offered only while this person and the day still have room for one (else the app draws its own art)
    const aiImagesUser = aiImagesFor(AI_IMAGES, userId);
    const aiImagesHere = aiImagesUser && kind === 'generate' && !!process.env.OPENROUTER_API_KEY && AI_IMAGES_LEDGER.room(userId).ok;
    const rules = withAiImageRules(withKnowledge(withBestDefault(extras.rules(plan ? plan.rules(baseRules) : baseRules), bestDefault), knowledge), aiImagesHere); // the maker's standing instructions (lib/knowledge.js), below the platform rules
    const browser = {}; // what the last browser check could do (lib/browsercheck.js checkSummary); stored on the project
    const checks = withAdminCheck((files) => fullChecks(files, { vibe: VIBE_ON, verify: VERIFY_ON, packs: PACK_ON, packConfig, screenValues: SCREEN_ON, authCode: AUTH_CODE_ON, payHonest: PAY_HONEST_ON, payKnownText, payChangedPaths: payChanged(files), status: browser }), { on: ADMIN_ON, maker: MAKER_ON });
    const checkDraft = extras.wrapCheck(plan ? async (files, at) => plan.check(files, await checks(files), at?.pass) : checks);
    // each check and model call also reports the build's real stage (lib/buildStage.js); nothing else changes
    const check = stages ? stages.wrapCheck(checkDraft) : checkDraft;
    const calls = []; // this build's model calls (lib/speed.js speedSummary)
    const buildLlm = directLlm.view({ fields: { requestId, kind }, skip: skipFor(routeTest), onCall: (line) => calls.push(line) });
    const llm = extras.wrapLlm(stages ? stages.wrapLlm(buildLlm) : buildLlm); // open questions: the reply's <open_questions> block is read
    const scan = (files) => scanGenerated(files, { allowedHosts: allowedHostsFor(projectId) });
    const deadlineMs = parseInt(process.env.DIRECT_DEADLINE_MS || '480000', 10);
    const deadline = Date.now() + deadlineMs;
    const genArgs = { bestDefault, diagnose, ask, notes, answer, nochange, honest: HONEST_ON && (INBOX_ON ? HONEST_RULES_INBOX : true), screen: SCREEN_ON, image: prepared?.ok ? prepared.image : null, visionModels: VISION_MODELS, prompt: safePrompt, kind, existing, llm, models: MODELS, rules, data: withAiImageTurn(plan?.turn, aiImagesHere, safePrompt), edits: EDIT_CHANGES_ON, check, scan, deadlineMs, fallbackMinMs: kind === 'tweak' ? DIRECT_FALLBACK_MIN_MS : 0, timeouts: DIRECT_MODEL_TIMEOUTS, effort: kind === 'tweak' ? changeEffort(effort) : null, editRepairs: kind === 'tweak' && editRepairs === true, watch: (kind === 'tweak' || kind === 'generate') && stallWatch === true ? STALL_WATCH : null }; // stall watch: changes and new builds (CHANGE_STALL_WATCH on the API)
    // a change whose models failed (provider error, refusal, cut off) gets one more try inside the same deadline (lib/generate.js retryChange);
    // the second try goes straight to the generator (the tool loop already had its turn)
    const r = await retryChange(
        (ms, again) => (again ? generateApp({ ...genArgs, deadlineMs: ms }) : generateOrLoop({ ...genArgs, deadlineMs: ms }, { generateApp, config: TOOL_LOOP, ledger: TOOL_LOOP_LEDGER, emit: (name, f) => logEvent(name, { requestId, ...f }), oversize })),
        { kind, deadlineMs, minMs: CHANGE_RETRY_MIN_MS, llm, models: MODELS, onRetry: (f) => logEvent('change_retry', { requestId, ...f }) },
    );
    const picture = !prepared ? undefined : !prepared.ok ? prepared.reason : !r.ok ? 'attached' : r.imageUsed ? 'sent' : 'not_sent';
    if (process.env.BUILD_REPORT_ENABLED === 'true') browser.picture = picture;
    const retry = { ...(r.retried && { retried: r.retried }), ...(r.retrySkipped && { retrySkipped: r.retrySkipped }) };
    const speed = () => speedSummary(calls);
    if (!r.ok) return { success: false, speed: speed(), cause: r.cause, attempts: r.attempts, costUsd: r.costUsd, scrubbed, picture, toolLoop: r.toolLoop, ...retry };
    if (r.reply) return { success: true, speed: speed(), ...(r.nothingChanged && { nothingChanged: true }), reply: r.reply, model: r.model, attempts: r.attempts, costUsd: r.costUsd, fixes: r.fixes, scrubbed, picture, toolLoop: r.toolLoop, ...retry };
    if (r.question) return { success: true, question: r.question, model: r.model, attempts: r.attempts, costUsd: r.costUsd, fixes: r.fixes, scrubbed, picture };
    let checkLoop;
    if (CHECK_LOOP.enabled) {
        const forRun = (files) => filesForRun(files, { packs: PACK_ON, verify: VERIFY_ON, vibe: VIBE_ON, authCode: AUTH_CODE_ON });
        const loop = await checkAndRepair({ prompt: safePrompt, files: r.files, llm, rules, check, scan, forRun, config: CHECK_LOOP, ledger: CHECK_LOOP_LEDGER, deadline });
        checkLoop = loopOutcome(loop.report);
        r.costUsd += loop.report.costUsd;
        if (loop.files !== r.files) { r.files = loop.files; delete r.unchanged; }
    }
    const done = plan?.finish(r.files); // after any repair: what ships never has a table open wider than the floor allows
    if (done) r.files = done.files;
    r.files = extras.finish(r.files);
    // the self-test (lib/selftest.js, SELF_TEST_ENABLED): a new app used at phone size, one repair when something failed, and the list
    // of what passed, failed and could not be tried; when it runs, the flow check below stands aside (its note would repeat it)
    const tested = await extras.selfTest({ files: r.files, forRun: (f) => filesForRun(f, { packs: PACK_ON, verify: VERIFY_ON, vibe: VIBE_ON, authCode: AUTH_CODE_ON }), repair: directLlm ? { llm, model: DIRECT_MODELS.find((m) => !llm.isOpen?.(m)) || DIRECT_MODELS[0], rules, prompt: safePrompt, check, scan, watch: genArgs.watch } : null });
    if (tested.files !== r.files) { const again = plan?.finish(tested.files); r.files = extras.finish(again ? again.files : tested.files); delete r.unchanged; }
    const flow = await extras.verify(r.files, filesForRun(r.files, { packs: PACK_ON, verify: VERIFY_ON, vibe: VIBE_ON, authCode: AUTH_CODE_ON }));
    let shipped = injectPhotos(injectHooks(injectSdk(r.files, { sdk: VIBE_SDK, enabled: VIBE_ON, verifySdk: VERIFY_ON ? VERIFY_SDK : null, authCode: AUTH_CODE_ON, authGoogle: AUTH_GOOGLE_ON, maker: MAKER_ON }), { hooks: PACK_HOOKS, enabled: PACK_ON }), { enabled: DESIGN_ON });
    let aiImages; // counts only; never fails the build (lib/aiimages.js)
    if (aiImagesUser && kind === 'generate') {
        const added = await addAiImages(shipped, { config: { ...AI_IMAGES, enabled: aiImagesHere }, ledger: AI_IMAGES_LEDGER, userId, apiKey: process.env.OPENROUTER_API_KEY, baseUrl: OPENROUTER_BASE_URL, deadline: Date.now() + 60000 });
        shipped = added.files;
        aiImages = added.report || undefined;
        const need = aiImagesHere ? pictureNeed(safePrompt) : undefined; // 'must': the request was told pictures are required
        if (aiImages) { r.costUsd += aiImages.costUsd || 0; logEvent('ai_images', { requestId, need, ...aiImages }); }
        else if (aiImagesHere) { AI_IMAGES_LEDGER.count(need === 'must' ? 'unusedMust' : 'unused'); logEvent('ai_images', { requestId, offered: true, need, asked: 0 }); } // offered, and the app asked for none
    }
    writeFiles(projectDir, shipped);
    return { success: true, speed: speed(), ...retry, ...(aiImages && { aiImages }), openQuestions: extras.openQuestions(), ...(r.unchanged && { unchanged: true }), model: r.model, attempts: r.attempts, costUsd: r.costUsd, fixes: r.fixes, scrubbed, checkLoop, picture, notes: notes ? extras.notes(withDeviceNote(r.notes, done?.record)) : r.notes, data: done || flow || extras.slots || tested.report ? { ...done?.record, ...extras.record() } : undefined, edits: r.edits, toolLoop: r.toolLoop, unresolved: r.unresolved, check: checkSummary(browser, r.unresolved), ...(tested.report && { selfTest: tested.report }) };
}

// One outcome line per build, logged exactly once on every exit path (including the silent error paths).
function makeOutcome(requestId, kind, direct) {
    const t0 = Date.now();
    const ctx = { run: null, delivered: false, done: false };
    ctx.finish = () => {
        if (ctx.done) return;
        ctx.done = true;
        const r = ctx.run;
        let result;
        if (ctx.delivered) result = 'ok';
        else if (direct) result = ['no_files', 'check_failed', 'scan_failed', 'provider_error', 'declined_text', 'budget', 'timeout'].includes(r?.cause) ? r.cause : 'provider_error';
        else if (r?.quotaError) result = 'cli_failed';
        else if (r?.error === 'Timeout') result = 'timeout';
        else if (r && !r.success) result = 'cli_no_app';
        else result = 'provider_error';
        logOutcome({ requestId, kind, generator: direct ? 'direct' : 'claude', model: r?.model, result, attempts: r?.attempts, costUsd: r?.costUsd, fixes: r?.fixes, scrubbed: r?.scrubbed || 0, picture: r?.picture, ...(r?.question && { asked: true }), ...(r?.reply && { answered: true }), ...(r?.checkLoop && { checkLoop: r.checkLoop }), ...(r?.aiImages && { aiImages: r.aiImages }), ...(r?.nothingChanged && { nothingChanged: true }), ...(r?.unchanged && { unchanged: true }), ...(r?.data && { data: r.data }), ...(r?.edits && { edits: r.edits }), ...(r?.toolLoop && { toolLoop: r.toolLoop }), ...(r?.retried && { retried: r.retried }), ...(r?.retrySkipped && { retrySkipped: r.retrySkipped }), ...(r?.check && { browserCheck: r.check.browser }), ...(r?.unresolved?.length && { unresolved: r.unresolved.length, unresolvedWhy: r.unresolved.slice(0, 3).map((p) => String(p).slice(0, 120)) }), latencyMs: Date.now() - t0 });
    };
    return ctx;
}

// ============================================
// Claude CLI Discovery
// ============================================

function findClaudeCLI() {
    try {
        const result = execSync('which claude-multi', { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
        if (result.trim()) return result.trim();
    } catch {}
    const paths = ['/usr/local/bin/claude-multi', '/usr/bin/claude-multi'];
    for (const p of paths) {
        if (fs.existsSync(p)) return p;
    }
    throw new Error('Claude CLI not found');
}

// ============================================
// Quota Detection
// ============================================

const QUOTA_PATTERNS = [
    "You're out of extra usage", "You've hit your limit", 'hit your limit',
    'out of extra usage', 'usage limit', 'rate limit exceeded', 'quota exceeded',
    'resets 8am', 'resets 7am', 'resets at', 'resets 5am', 'resets 6am',
];

let quotaExhausted = false;
let quotaResetTime = null;

function containsQuotaError(text) {
    const lower = text.toLowerCase();
    return QUOTA_PATTERNS.some(p => lower.includes(p.toLowerCase()));
}

function extractResetTime(text) {
    const m = text.match(/resets?\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm)\s*(?:PT|PST|PDT|Pacific|UTC)?)/i);
    return m ? m[1].trim() : null;
}

function getQuotaErrorMessage() {
    return quotaResetTime
        ? `AI usage limit reached. Service resets at ${quotaResetTime}. Please try again after that.`
        : 'AI usage limit reached. The service typically resets at 8am Pacific Time. Please try again later.';
}

const MAX_CONCURRENT = parseInt(process.env.MAX_CONCURRENT || '2');
const slots = createSlotTracker(MAX_CONCURRENT, (kind) => console.warn(`[slots] anomaly: ${kind} (active=${slots.active})`));

// ============================================
// CLAUDE.md
// ============================================

const CLAUDE_MD = `# Web Application Project

You are building a self-contained web application that runs in a mobile WebView.

## Project Structure
index.html is the entry point (REQUIRED). CSS and JS can be inline or in separate files.

## Rules
- No external dependencies: no CDNs, no external APIs, no external fonts/images
- No node_modules: pure browser project
- Mobile-first: responsive design, touch-friendly, viewport meta required
- Self-contained: must work offline

## Must include in index.html
- <meta name="viewport" content="width=device-width, initial-scale=1.0">
- Responsive layout that works on phones and tablets

## Fully Functional — Zero Shortcuts
- Every button must have a working click handler
- Every form must validate and process input
- Every game must have working win/lose/score logic
- Every counter/timer must actually count
- Use localStorage to persist data where appropriate

Do NOT leave TODO comments, empty functions, or placeholder text.

## Win Condition (REQUIRED for games)
- Every game MUST have a clear, reachable end state: level complete, puzzle solved, time up, or lives exhausted
- NO infinite games — the game must end within a reasonable number of actions or a fixed time limit
- Show a distinct "Game Over", "You Win", or "Level Complete" screen when the game ends
- The player must always be able to reach the end state through normal play

## Scores (REQUIRED for games)
When the game ends (win OR lose), show the result with the best results so far and a "Play Again" button that resets the game.
- Keep the best scores (for a puzzle without points, the best completion times) in localStorage and label them as this device's own. Never invent other players, names or ranks.
- Never send a score, a name or an id to an outside service. A leaderboard shared between players is possible only with a platform data feature described in these rules; without one, show only this device's results.
`;

// ============================================
// Project Folder Management
// ============================================

function setupProjectFolder(requestId) {
    const projectDir = path.join(PROJECTS_DIR, requestId);
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'CLAUDE.md'), CLAUDE_MD);
    return projectDir;
}

function cleanupProjectFolder(projectDir) {
    try { fs.rmSync(projectDir, { recursive: true, force: true }); } catch {}
}

// ============================================
// ZIP / UNZIP
// ============================================

const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        table[i] = c;
    }
    return table;
})();

function crc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function zipProjectFolder(projectDir) {
    const files = [];
    function walk(dir, prefix = '') {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'CLAUDE.md' || entry.name === '.claude' || entry.name === '.git') continue;
            const fullPath = path.join(dir, entry.name);
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) walk(fullPath, rel);
            else files.push({ rel, fullPath });
        }
    }
    walk(projectDir);

    const entries = [], buffers = [];
    let offset = 0;

    for (const file of files) {
        const content = fs.readFileSync(file.fullPath);
        const compressed = zlib.deflateRawSync(content);
        const nameBuffer = Buffer.from(file.rel, 'utf-8');
        const crc = crc32(content);

        const localHeader = Buffer.alloc(30 + nameBuffer.length);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4); localHeader.writeUInt16LE(0, 6); localHeader.writeUInt16LE(8, 8);
        localHeader.writeUInt16LE(0, 10); localHeader.writeUInt16LE(0, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(compressed.length, 18); localHeader.writeUInt32LE(content.length, 22);
        localHeader.writeUInt16LE(nameBuffer.length, 26); localHeader.writeUInt16LE(0, 28);
        nameBuffer.copy(localHeader, 30);

        entries.push({ nameBuffer, crc, compressed, content, localHeaderOffset: offset });
        buffers.push(localHeader, compressed);
        offset += localHeader.length + compressed.length;
    }

    const centralStart = offset;
    const centralBuffers = [];
    for (const entry of entries) {
        const cdHeader = Buffer.alloc(46 + entry.nameBuffer.length);
        cdHeader.writeUInt32LE(0x02014b50, 0);
        cdHeader.writeUInt16LE(20, 4); cdHeader.writeUInt16LE(20, 6); cdHeader.writeUInt16LE(0, 8); cdHeader.writeUInt16LE(8, 10);
        cdHeader.writeUInt16LE(0, 12); cdHeader.writeUInt16LE(0, 14);
        cdHeader.writeUInt32LE(entry.crc, 16);
        cdHeader.writeUInt32LE(entry.compressed.length, 20); cdHeader.writeUInt32LE(entry.content.length, 24);
        cdHeader.writeUInt16LE(entry.nameBuffer.length, 28); cdHeader.writeUInt16LE(0, 30); cdHeader.writeUInt16LE(0, 32);
        cdHeader.writeUInt16LE(0, 34); cdHeader.writeUInt16LE(0, 36); cdHeader.writeUInt32LE(0, 38);
        cdHeader.writeUInt32LE(entry.localHeaderOffset, 42);
        entry.nameBuffer.copy(cdHeader, 46);
        centralBuffers.push(cdHeader);
        offset += cdHeader.length;
    }

    const centralSize = offset - centralStart;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralSize, 12); eocd.writeUInt32LE(centralStart, 16); eocd.writeUInt16LE(0, 20);

    const zipBuffer = Buffer.concat([...buffers, ...centralBuffers, eocd]);
    return Promise.resolve({ base64: zipBuffer.toString('base64'), sizeBytes: zipBuffer.length });
}

function unzipBundle(base64Bundle, targetDir) {
    const zipBuffer = Buffer.from(base64Bundle, 'base64');
    let eocdOffset = -1;
    for (let i = zipBuffer.length - 22; i >= 0; i--) {
        if (zipBuffer.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
    }
    if (eocdOffset === -1) throw new Error('Invalid ZIP: no end of central directory');

    const centralDirOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
    const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
    let offset = centralDirOffset;

    for (let i = 0; i < totalEntries; i++) {
        if (zipBuffer.readUInt32LE(offset) !== 0x02014b50) break;
        const compressionMethod = zipBuffer.readUInt16LE(offset + 10);
        const compressedSize = zipBuffer.readUInt32LE(offset + 20);
        const uncompressedSize = zipBuffer.readUInt32LE(offset + 24);
        const nameLength = zipBuffer.readUInt16LE(offset + 28);
        const extraLength = zipBuffer.readUInt16LE(offset + 30);
        const commentLength = zipBuffer.readUInt16LE(offset + 32);
        const localHeaderOffset = zipBuffer.readUInt32LE(offset + 42);
        const fileName = zipBuffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf-8');

        if (!fileName.endsWith('/') && uncompressedSize > 0) {
            const localNameLength = zipBuffer.readUInt16LE(localHeaderOffset + 26);
            const localExtraLength = zipBuffer.readUInt16LE(localHeaderOffset + 28);
            const dataOffset = localHeaderOffset + 30 + localNameLength + localExtraLength;
            const compressedData = zipBuffer.subarray(dataOffset, dataOffset + compressedSize);
            const fileContent = compressionMethod === 8 ? zlib.inflateRawSync(compressedData) : compressedData;
            const outPath = entryPath(targetDir, fileName); // null: outside the folder, or a git metadata path
            if (!outPath) { offset += 46 + nameLength + extraLength + commentLength; continue; } // skip it and go on with the next entry
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, fileContent);
        }
        offset += 46 + nameLength + extraLength + commentLength;
    }
}

function listProjectFiles(projectDir) {
    const files = [];
    function walk(dir, prefix = '') {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'CLAUDE.md' || entry.name === '.claude' || entry.name === '.git') continue;
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
            else files.push({ path: rel, size: fs.statSync(path.join(dir, entry.name)).size });
        }
    }
    walk(projectDir);
    return files;
}

// ============================================
// Claude Runner
// ============================================

function runClaudeCommand(claudePath, prompt, cwd, requestId, maxTurns = 20) {
    if (!cliBuildsEnabled()) {
        console.error(`[${requestId}] ${CLI_DISABLED_ERROR}: no CLI process started`);
        return Promise.resolve({ success: false, output: '', error: CLI_DISABLED_ERROR, quotaError: false });
    }
    return new Promise((resolve) => {
        const { args, env } = cliSpawnOptions({ prompt, maxTurns, home: os.homedir() });

        console.log(`[${requestId}] Claude CLI starting (maxTurns: ${maxTurns})...`);

        const proc = spawn(claudePath, args, {
            cwd,
            env,
            stdio: ['ignore', 'pipe', 'pipe']
        });

        let stderr = '';
        const assistantBlocks = [];

        const timeout = setTimeout(() => {
            console.log(`[${requestId}] Timeout after 8 min`);
            proc.kill('SIGTERM');
            resolve({ success: false, output: assistantBlocks.join(''), error: 'Timeout', quotaError: false });
        }, 480000);

        proc.stdout?.on('data', (data) => {
            for (const line of data.toString().split('\n').filter(l => l.trim())) {
                try {
                    const event = JSON.parse(line);
                    if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
                        assistantBlocks.push(event.delta.text || '');
                    } else if (event.type === 'result') {
                        console.log(`[${requestId}] Claude finished`);
                    }
                } catch {}
            }
        });

        proc.stderr?.on('data', (data) => {
            stderr += data.toString();
        });

        proc.on('close', (code) => {
            clearTimeout(timeout);
            const output = assistantBlocks.join('');
            const isQuotaError = containsQuotaError(stderr) || containsQuotaError(output);
            const resetTime = isQuotaError ? (extractResetTime(stderr) || extractResetTime(output) || null) : null;

            if (isQuotaError) {
                if (!quotaExhausted) reportFailure('worker:llm_quota_exhausted', new Error('LLM quota or credit exhausted: every build will fail until it resets')); // once per exhaustion, not per build
                quotaExhausted = true;
                if (resetTime) quotaResetTime = resetTime;
                setTimeout(() => { quotaExhausted = false; quotaResetTime = null; }, 3600000);
                resolve({ success: false, output, error: 'Quota exhausted', quotaError: true, resetTime });
            } else if (code === 0) {
                if (quotaExhausted) { quotaExhausted = false; quotaResetTime = null; }
                resolve({ success: true, output, quotaError: false });
            } else {
                resolve({ success: false, output, error: `Exit code ${code}`, quotaError: false });
            }
        });

        proc.on('error', (error) => {
            clearTimeout(timeout);
            resolve({ success: false, output: '', error: error.message, quotaError: false });
        });
    });
}

// ============================================
// Auth & Health
// ============================================

function authMiddleware(req, res, next) {
    if (!isWorkerKey(req.headers['x-worker-secret'], WORKER_SECRET)) return res.status(401).json({ error: 'Unauthorized' });
    next();
}

// Readiness of the build path. Builds routed to the direct generator do not need the Claude broker; the rest do. Authenticated (reveals broker state).
app.get('/ready', authMiddleware, async (req, res) => {
    const off = async () => ({ ready: false, mode: 'broker', reason: CLI_DISABLED_ERROR });
    const out = await checkBuildPathReady({ directPercent: DIRECT_PERCENT, directLlm, ...(cliBuildsEnabled() ? {} : { checkBroker: off }) });
    res.status(out.ready ? 200 : 503).json(out);
});

// The day's AI picture counts and spend (lib/aiimages.js): counts only, no user ids. Authenticated.
app.get('/ai-images/stats', authMiddleware, (req, res) => res.json({ enabled: AI_IMAGES.enabled, ...AI_IMAGES_LEDGER.summary() }));

app.get('/health', (req, res) => {
    let cliAvailable = false, cliPath = '';
    try { cliPath = findClaudeCLI(); cliAvailable = true; } catch {}
    res.json({ healthy: true, cliAvailable, cliPath, activeGenerations: slots.active, maxConcurrent: MAX_CONCURRENT, quotaExhausted, quotaResetTime, uptime: process.uptime(), askSupported: true, honestRules: HONEST_ON, screenChecks: SCREEN_ON, notesSupported: true, answerSupported: true, noChangeSupported: true, bestDefaultSupported: true, changeEffortSupported: true, editRepairsSupported: true, stallWatchSupported: STALL_WATCH, signInCode: AUTH_CODE_ON, signInGoogle: AUTH_GOOGLE_ON, makerRole: MAKER_ON, adminGuard: ADMIN_ON, designRules: DESIGN_ON, backendRules: BACKEND_RULES_ON, editChanges: EDIT_CHANGES_ON, toolLoop: TOOL_LOOP.enabled ? { enabled: true, model: TOOL_LOOP.model, fallbackModel: TOOL_LOOP.fallbackModel, maxSteps: TOOL_LOOP.maxSteps, maxUsd: TOOL_LOOP.maxUsd, maxMs: TOOL_LOOP.maxMs } : { enabled: false }, inbox: INBOX_ON, ...extrasFlags(), nextSteps: NEXT_STEPS_ON, progressText: PROGRESS_TEXT_ON, checkLoop: CHECK_LOOP.enabled ? { enabled: true, model: CHECK_LOOP.model, maxUsd: CHECK_LOOP.maxUsd, maxMs: CHECK_LOOP.maxMs, dailyUsd: CHECK_LOOP.dailyUsd } : { enabled: false }, diagnoseEdits: DIAGNOSE_ON, direct: { enabled: !!directLlm, percent: DIRECT_PERCENT, models: DIRECT_MODELS, timeouts: DIRECT_MODEL_TIMEOUTS, breakersOpen: DIRECT_MODELS.filter((m) => directLlm?.isOpen(m)), openaiDirect: !!openAiDirectLlm, dailyBudgetUsd: directLlm?.dailyBudgetUsd ?? null, spentTodayUsd: directLlm ? Number(directLlm.spentToday.toFixed(4)) : null, changeRetry: Number.isFinite(CHANGE_RETRY_MIN_MS) ? { minMs: CHANGE_RETRY_MIN_MS } : false }, vibe: { enabled: VIBE_ON }, slides: SLIDES_ON, dataDash: DASH_ON });
});

// ============================================
// POST /generate — Build an app
// ============================================

app.post('/generate', authMiddleware, async (req, res) => {
    const { prompt, userId, stream, referenceImage, callbackUrl, callbackSecret, projectId } = req.body;
    // The API asks for it per build (ask === true): the model may answer with a question instead of the app. Direct builds only.
    const ask = req.body.ask === true;
    const open = req.body.openQuestions === true; // the client shows open questions after the build: nothing is asked before it (lib/openquestions.js)
    const notes = req.body.notes === true; // likewise: what changed, what was not checked, a next step
    const answer = req.body.answer === true; // likewise: a greeting or a question may be answered instead of built
    const bestDefault = req.body.bestDefault === true; // the API's BEST_DEFAULT_ENABLED: build the most likely meaning, never ask first
    console.log(`[ENTRY] /generate: userId=${userId}, hasCallback=${!!callbackUrl}, promptLen=${prompt?.length}`);

    if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
        return res.status(400).json({ error: 'App description is required' });
    }

    // a deck is asked for only by an API with its own slides switch on; this worker must have it on too, else nothing starts
    const slides = req.body.outputType === 'slides';
    if (slides && (!SLIDES_ON || !directLlm)) return res.status(400).json({ error: 'Slides are not available on this worker.', code: 'slides_unavailable' });
    // likewise a dashboard: asked for only by an API with DATA_DASH_ENABLED on, and it carries the parsed rows
    const dash = req.body.outputType === 'dashboard';
    if (dash && (!DASH_ON || !directLlm)) return res.status(400).json({ error: 'Dashboards are not available on this worker.', code: 'dash_unavailable' });
    if (dash && !normalizeData(req.body.data).ok) return res.status(400).json({ error: 'The data is not usable.', code: 'bad_data' });

    if (slots.full()) {
        return res.status(429).json({ error: 'Worker busy. Try again in a moment.' });
    }

    const routeTest = req.body.routeTest === 'skip-openrouter' ? 'skip-openrouter' : null;
    const direct = slides || dash || useDirect(routeTest);
    if (!direct && quotaExhausted) {
        return res.status(503).json({ error: getQuotaErrorMessage(), quotaExhausted: true, resetTime: quotaResetTime });
    }

    const releaseSlot = slots.acquire();
    const startTime = Date.now();
    const requestId = `app-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const outcome = makeOutcome(requestId, 'generate', direct);
    let projectDir = null;

    // Fire-and-forget mode — respond immediately, POST result to callbackUrl when done
    if (callbackUrl && stream !== true) {
        res.status(202).json({ success: true, requestId, message: 'Build started' });
    }

    // SSE mode — keep connection open
    const isSSE = stream === true;
    let heartbeatInterval = null;
    if (isSSE) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
        heartbeatInterval = setInterval(() => { try { res.write(':heartbeat\n\n'); } catch {} }, 15000);
        res.on('close', () => { if (heartbeatInterval) clearInterval(heartbeatInterval); });
    }

    // The build's real stage (lib/buildStage.js): on the stream for a streaming client, to the API's progress route otherwise.
    const progressUrl = callbackUrl && !isSSE ? progressUrlFor(callbackUrl) : null;
    const stages = createStageReporter({
        enabled: PROGRESS_TEXT_ON && !!direct, change: false, words: prompt, llm: directLlm, models: DIRECT_MODELS,
        model: process.env.PROGRESS_TEXT_MODEL || null, requestId, progressUrl, secret: callbackSecret,
        sse: isSSE ? (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`) : null,
    });

    function sendStatus(message, detail, progressPercent = 10) {
        console.log(`[${requestId}] ${message}${detail ? ': ' + detail : ''}`);
        if (isSSE) {
            res.write(`data: ${JSON.stringify({ type: 'status', ...(stages.stage && { stage: stages.stage }), phase: 'generate', message, detail, progressPercent, progressEndPct: 95, estimatedSecondsRemaining: 120 })}\n\n`);
        }
    }

    // cause and costUsd: why it failed and what the failed run cost, for the API's failure records and its retry limits (never shown)
    const failInfo = () => ({ ...(typeof outcome.run?.cause === 'string' && { cause: outcome.run.cause }), ...(Number.isFinite(outcome.run?.costUsd) && { costUsd: outcome.run.costUsd }) });
    function sendError(error) {
        if (isSSE) { res.write(`data: ${JSON.stringify({ type: 'error', error, ...failInfo() })}\n\n`); try { res.end(); } catch {} }
        else if (!callbackUrl) { res.status(503).json({ error }); }
        if (callbackUrl) deliverCallback(callbackUrl, { status: 'failed', error, userId, secret: callbackSecret, ...failInfo() }, 10000, 'failed', { requestId });
    }

    function sendResult(data) {
        if (isSSE) { res.write(`data: ${JSON.stringify({ type: 'result', ...data })}\n\n`); try { res.end(); } catch {} }
        else if (!callbackUrl) { res.json(data); }
        if (callbackUrl) deliverCallback(callbackUrl, { bundle: data.bundle, status: 'ready', userId, secret: callbackSecret, ...(data.notes && { notes: data.notes }), ...(data.nextSteps && { nextSteps: data.nextSteps }), ...(data.summary && { summary: data.summary }), ...(data.openQuestions && { openQuestions: data.openQuestions }), ...(data.check && { check: data.check }), ...(data.selfTest && { selfTest: data.selfTest }) }, 30000, 'ready', { requestId }).then((ok) => { if (ok) console.log(`[${requestId}] Callback sent`); else console.error(`[${requestId}] Callback failed`); });
    }

    // No files and no bundle either: words go back by the same route.
    function sendReply(reply) {
        if (isSSE) { res.write(`data: ${JSON.stringify({ type: 'reply', reply })}\n\n`); try { res.end(); } catch {} }
        else if (!callbackUrl) { res.json({ success: true, reply }); }
        if (callbackUrl) deliverCallback(callbackUrl, { status: 'reply', reply, userId, secret: callbackSecret }, 15000, 'reply', { requestId });
    }

    // No files and no bundle: the question goes back by the same route a result would.
    function sendQuestion(question) {
        if (isSSE) { res.write(`data: ${JSON.stringify({ type: 'question', question })}\n\n`); try { res.end(); } catch {} }
        else if (!callbackUrl) { res.json({ success: true, question }); }
        if (callbackUrl) deliverCallback(callbackUrl, { status: 'question', question, userId, secret: callbackSecret }, 15000, 'question', { requestId });
    }

    console.log(`[${requestId}] Building for ${userId}: "${scrubSecrets(String(prompt)).text.slice(0, 200)}"`);

    try {
        const claudePath = direct ? null : findClaudeCLI();
        projectDir = setupProjectFolder(requestId);

        // The command-line builder reads the reference picture from a file. The direct builder gets it in the request
        // (runDirect), so it is never written into the project there.
        if (!direct && referenceImage && typeof referenceImage === 'string') {
            try {
                fs.writeFileSync(path.join(projectDir, 'reference.png'), Buffer.from(referenceImage, 'base64'));
                fs.appendFileSync(path.join(projectDir, 'CLAUDE.md'), `\n## Reference Image\nA reference image is at ./reference.png. Read it and use it as visual inspiration. Do NOT embed it — recreate the visual elements with CSS/SVG/Canvas.\n`);
            } catch {}
        }

        const hasImage = referenceImage && fs.existsSync(path.join(projectDir, 'reference.png'));

        stages.generating();
        sendStatus('Building your app', prompt.substring(0, 60), 10);

        const buildPrompt = `Build a complete web application: "${prompt.trim()}"
${hasImage ? '\nA reference image is at ./reference.png — read it first and use it as design inspiration.\n' : ''}
Read CLAUDE.md for all requirements and constraints.

Build the full app now. Create index.html as the entry point plus any needed CSS/JS files.
Every feature must be fully implemented and working. No TODOs, no placeholders, no stubs.`;

        const result = dash
            ? await runDash({ kind: 'generate', prompt, data: req.body.data, projectDir, requestId })
            : slides
            ? await runSlides({ kind: 'generate', prompt, outline: Array.isArray(req.body.outline) ? req.body.outline.slice(0, 12) : null, source: typeof req.body.sourceText === 'string' ? req.body.sourceText : null, projectDir, requestId })
            : direct
            ? await runDirect({ kind: 'generate', prompt, projectDir, projectId, referenceImage, ask, open, notes, answer, stages, userId, requestId, routeTest, bestDefault, retryAttempt: req.body.retryAttempt, stallWatch: req.body.stallWatch === true })
            : await runClaudeCommand(claudePath, buildPrompt, projectDir, requestId, 20);
        outcome.run = result;

        if (result.reply) {
            console.log(`[${requestId}] Answered in words, nothing built`);
            outcome.delivered = true;
            releaseSlot();
            return sendReply(result.reply);
        }

        if (result.question) {
            console.log(`[${requestId}] Asking before building (${result.question.options.length} options)`);
            outcome.delivered = true;
            releaseSlot();
            return sendQuestion(result.question);
        }

        if (!result.success) {
            releaseSlot();
            if (result.quotaError) return sendError(getQuotaErrorMessage());
            if (direct && result.cause === 'scan_failed') return sendError(userMessageForCause('scan_failed'));
            if (slides) return sendError('The slides could not be made. Please try again.');
            if (dash) return sendError('The dashboard could not be made. Please try again.');
            // Check if files were created despite non-zero exit
            if (!fs.existsSync(path.join(projectDir, 'index.html'))) {
                const htmlFiles = fs.readdirSync(projectDir).filter(f => f.endsWith('.html') && f !== 'CLAUDE.md');
                if (htmlFiles.length > 0) {
                    fs.renameSync(path.join(projectDir, htmlFiles[0]), path.join(projectDir, 'index.html'));
                } else {
                    return sendError('No app files were created. Please try again with a different description.');
                }
            }
        }

        // Ensure index.html exists
        if (!fs.existsSync(path.join(projectDir, 'index.html'))) {
            const htmlFiles = fs.readdirSync(projectDir).filter(f => f.endsWith('.html') && f !== 'CLAUDE.md');
            if (htmlFiles.length > 0) {
                fs.renameSync(path.join(projectDir, htmlFiles[0]), path.join(projectDir, 'index.html'));
            } else {
                releaseSlot();
                return sendError('No app files were created. Please try again with a different description.');
            }
        }

        sendStatus('Packaging app', 'Creating bundle', 95);

        // the creator's picture is an input to the build, not one of the app's files
        if (hasImage) fs.rmSync(path.join(projectDir, 'reference.png'), { force: true });

        const zip = await zipProjectFolder(projectDir);
        const files = listProjectFiles(projectDir);
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

        console.log(`[${requestId}] App complete in ${elapsed}s (${files.length} files, ${(zip.sizeBytes / 1024).toFixed(1)}KB)`);

        outcome.delivered = true;
        sendResult({
            success: true,
            bundle: zip.base64,
            bundleSize: zip.sizeBytes,
            files,
            generationTime: elapsed,
            quality: { criticalIssues: 0, warnings: 0, phasesCompleted: 1 },
            generator: direct ? 'direct' : 'claude',
            model: result.model || null,
            ...(result.notes && { notes: result.notes }),
            ...(result.check && { check: result.check }),
            ...(result.openQuestions?.ids?.length && { openQuestions: result.openQuestions }),
            ...(result.selfTest && { selfTest: result.selfTest }),
            ...(slides ? { outputType: 'slides' } : dash ? { outputType: 'dashboard' } : nextStepsOf(projectDir, { requested: req.body.nextSteps === true, request: prompt, notes: result.notes }))
        });

    } catch (error) {
        console.error(`[${requestId}] Error:`, error.message);
        sendError('Internal worker error. Please try again.');
    } finally {
        outcome.finish();
        stages.stop();
        releaseSlot();
        if (projectDir) setTimeout(() => cleanupProjectFolder(projectDir), 120000);
    }
});

// ============================================
// POST /customize — Fork and customize from parent bundle
// ============================================

app.post('/customize', authMiddleware, async (req, res) => {
    const { parentBundle, customizeDescription, appTitle, newTitle, stream } = req.body;

    if (!parentBundle) return res.status(400).json({ error: 'parentBundle is required' });
    if (!customizeDescription) return res.status(400).json({ error: 'customizeDescription is required' });
    if (slots.full()) return res.status(429).json({ error: 'Worker busy.' });
    const direct = useDirect();
    if (!direct && quotaExhausted) return res.status(503).json({ error: getQuotaErrorMessage(), quotaExhausted: true });

    const releaseSlot = slots.acquire();
    const startTime = Date.now();
    const requestId = `cust-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const outcome = makeOutcome(requestId, 'customize', direct);
    let projectDir = null;

    const isSSE = stream === true;
    let heartbeatInterval = null;
    if (isSSE) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
        heartbeatInterval = setInterval(() => { try { res.write(':heartbeat\n\n'); } catch {} }, 15000);
        res.on('close', () => { if (heartbeatInterval) clearInterval(heartbeatInterval); });
    }

    function sendError(error) {
        if (isSSE) { res.write(`data: ${JSON.stringify({ type: 'error', error })}\n\n`); try { res.end(); } catch {} }
        else { res.status(503).json({ error }); }
    }

    function sendResult(data) {
        if (isSSE) { res.write(`data: ${JSON.stringify({ type: 'result', ...data })}\n\n`); try { res.end(); } catch {} }
        else { res.json(data); }
    }

    console.log(`[${requestId}] Customize: "${scrubSecrets(customizeDescription).text.substring(0, 80)}"`);

    try {
        const claudePath = direct ? null : findClaudeCLI();
        projectDir = path.join(PROJECTS_DIR, requestId);
        fs.mkdirSync(projectDir, { recursive: true });
        unzipBundle(parentBundle, projectDir);
        fs.writeFileSync(path.join(projectDir, 'CLAUDE.md'), CLAUDE_MD + '\n## Customization\nModify the existing app. Keep it fully functional. Make only necessary changes.\n');

        if (isSSE) res.write(`data: ${JSON.stringify({ type: 'status', phase: 'generate', message: 'Customizing your app', progressPercent: 10, progressEndPct: 95 })}\n\n`);

        const customizePrompt = `Customize this web application:

Original app: "${appTitle || 'Unknown'}"
New title: "${newTitle || appTitle || 'Unknown'}"
Customization request: "${customizeDescription.trim()}"

Read all existing files first, then apply the changes. Keep all features working.`;

        const result = direct
            ? await runDirect({ kind: 'customize', prompt: customizePrompt, projectDir, projectId: req.body.projectId, words: customizeDescription })
            : await runClaudeCommand(claudePath, customizePrompt, projectDir, requestId, 15);
        outcome.run = result;

        if (direct && !result.success) {
            releaseSlot();
            return sendError(userMessageForCause(result.cause, 'Could not apply the customization. Please try again.'));
        }
        if (!result.success && result.quotaError) {
            releaseSlot();
            return sendError(getQuotaErrorMessage());
        }

        const zip = await zipProjectFolder(projectDir);
        const files = listProjectFiles(projectDir);
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(`[${requestId}] Customize complete in ${elapsed}s`);

        outcome.delivered = true;
        sendResult({ success: true, bundle: zip.base64, bundleSize: zip.sizeBytes, files, generationTime: elapsed, generator: direct ? 'direct' : 'claude', model: result.model || null });
    } catch (error) {
        console.error(`[${requestId}] Customize error:`, error.message);
        sendError('Internal error during customization.');
    } finally {
        outcome.finish();
        releaseSlot();
        if (projectDir) setTimeout(() => cleanupProjectFolder(projectDir), 120000);
    }
});

// ============================================
// Git Helpers
// ============================================

function checkGitAvailable() {
    try { execSync('git --version', { stdio: 'pipe' }); return true; } catch { return false; }
}

function getRepoName(projectId) { return `app-${projectId}`; }
function getCloneUrl(repoName) { return `https://x-access-token:${GITHUB_PAT}@github.com/${GITHUB_ORG}/${repoName}.git`; }

async function createGitHubRepo(repoName) {
    const response = await fetch(`https://api.github.com/orgs/${GITHUB_ORG}/repos`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${GITHUB_PAT}`, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: repoName, private: true, auto_init: false, description: 'VibeCoder app bundle' }),
    });
    if (response.status === 422) return { success: true, alreadyExists: true };
    if (!response.ok) throw new Error(`GitHub API error ${response.status}`);
    return { success: true };
}

async function getGitCommitHistory(repoName, limit = 20) {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_ORG}/${repoName}/commits?per_page=${limit}`, {
        headers: { 'Authorization': `Bearer ${GITHUB_PAT}`, 'Accept': 'application/vnd.github+json' },
    });
    if (!response.ok) { if (response.status === 409) return []; throw new Error(`GitHub API error ${response.status}`); }
    const commits = await response.json();
    return commits.map(c => ({ sha: c.sha, shortSha: c.sha.substring(0, 7), message: c.commit.message, date: c.commit.author.date, author: c.commit.author.name }));
}

const gitOps = makeGit({ cloneUrl: (r) => getCloneUrl(r) });
const gitClone = (repoName, targetDir) => gitOps.clone(repoName, targetDir);
const gitCommitAndPush = (repoDir, message, branch = 'main') => gitOps.commitAndPush(repoDir, message, branch);

async function initProjectRepo(projectId, base64Bundle) {
    if (!isSafeId(projectId)) throw new InputError('invalid project id');
    const repoName = getRepoName(projectId);
    await createGitHubRepo(repoName);
    const tempDir = path.join(PROJECTS_DIR, `init-${projectId}-${Date.now()}`);
    fs.mkdirSync(tempDir, { recursive: true });
    try {
        gitOps.init(tempDir);
        fs.writeFileSync(path.join(tempDir, '.gitignore'), 'CLAUDE.md\n.claude/\n');
        unzipBundle(base64Bundle, tempDir);
        const claudeMdPath = path.join(tempDir, 'CLAUDE.md');
        if (fs.existsSync(claudeMdPath)) fs.unlinkSync(claudeMdPath);
        const sha = gitOps.initialPush(tempDir, repoName);
        return { success: true, repoName, commitSha: sha };
    } finally {
        setTimeout(() => { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {} }, 5000);
    }
}

// ============================================
// POST /init-repo
// ============================================

app.post('/init-repo', authMiddleware, async (req, res) => {
    const { projectId, bundle } = req.body;
    if (!projectId || !bundle) return res.status(400).json({ error: 'projectId and bundle are required' });
    if (!isSafeId(projectId)) return res.status(400).json({ error: 'invalid project id' });
    if (!GITHUB_PAT) return res.status(503).json({ error: 'Git not configured' });
    try {
        const result = await initProjectRepo(projectId, bundle);
        res.json({ success: true, repoName: result.repoName, commitSha: result.commitSha });
    } catch (error) {
        res.status(500).json({ error: `Failed to initialize repo: ${error.message}` });
    }
});

// ============================================
// POST /tweak
// ============================================

app.post('/tweak', authMiddleware, async (req, res) => {
    const { projectId, repoName, tweakDescription, stream } = req.body;
    if (!tweakDescription) return res.status(400).json({ error: 'tweakDescription is required' });
    if (!repoName) return res.status(400).json({ error: 'repoName is required' });
    if (!isSafeRepoName(repoName) || (projectId != null && !isSafeId(projectId))) return res.status(400).json({ error: 'invalid id' });
    if (!GITHUB_PAT) return res.status(503).json({ error: 'Git not configured' });
    if (slots.full()) return res.status(429).json({ error: 'Worker busy.' });
    const direct = useDirect();
    if (!direct && quotaExhausted) return res.status(503).json({ error: getQuotaErrorMessage(), quotaExhausted: true });

    const releaseSlot = slots.acquire();
    const startTime = Date.now();
    const requestId = `tweak-${(projectId || 'x').substring(0, 8)}-${Date.now()}`;
    const outcome = makeOutcome(requestId, 'tweak', direct);
    let projectDir = null;
    let committed = false; // the change reached the app's repo: the API gives the person's change back only when this stays false

    const isSSE = stream === true;
    let heartbeatInterval = null;
    if (isSSE) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
        heartbeatInterval = setInterval(() => { try { res.write(':heartbeat\n\n'); } catch {} }, 15000);
        res.on('close', () => { if (heartbeatInterval) clearInterval(heartbeatInterval); });
    }

    const failInfo = () => ({ ...(typeof outcome.run?.cause === 'string' && { cause: outcome.run.cause }), ...(Number.isFinite(outcome.run?.costUsd) && { costUsd: outcome.run.costUsd }) });
    function sendError(error) {
        if (isSSE) { res.write(`data: ${JSON.stringify({ type: 'error', error, committed, ...failInfo() })}\n\n`); try { res.end(); } catch {} }
        else { res.status(503).json({ error, committed }); }
    }

    function sendResult(data) {
        if (isSSE) { res.write(`data: ${JSON.stringify({ type: 'result', ...data })}\n\n`); try { res.end(); } catch {} }
        else { res.json(data); }
    }

    console.log(`[${requestId}] Tweak: "${scrubSecrets(tweakDescription).text.substring(0, 100)}"`);
    const stages = createStageReporter({
        enabled: PROGRESS_TEXT_ON && !!direct, change: true, words: tweakDescription, llm: directLlm, models: DIRECT_MODELS,
        model: process.env.PROGRESS_TEXT_MODEL || null, requestId,
        sse: isSSE ? (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`) : null,
    });

    try {
        const claudePath = direct ? null : findClaudeCLI();
        projectDir = path.join(PROJECTS_DIR, requestId);
        fs.mkdirSync(projectDir, { recursive: true });

        if (isSSE) res.write(`data: ${JSON.stringify({ type: 'status', phase: 'generate', message: 'Preparing project', progressPercent: 5 })}\n\n`);

        // Clone repo
        try {
            gitClone(repoName, projectDir + '/repo');
            const repoDir = path.join(projectDir, 'repo');
            for (const file of fs.readdirSync(repoDir)) {
                if (file === '.git') continue;
                fs.renameSync(path.join(repoDir, file), path.join(projectDir, file));
            }
            fs.renameSync(path.join(repoDir, '.git'), path.join(projectDir, '.git'));
            fs.rmSync(repoDir, { recursive: true, force: true });
        } catch (err) {
            return sendError(`Failed to clone repo: ${err.message}`);
        }

        // a slides project (it holds deck.json) is changed through its deck while the switch is on: the page is rendered again from it
        const slidesEdit = SLIDES_ON && !!directLlm && fs.existsSync(path.join(projectDir, DECK_FILE));
        // a dashboard (it holds dashboard.json and data.json) is changed through its spec likewise; the rows stay as they are
        const dashEdit = !slidesEdit && DASH_ON && !!directLlm && fs.existsSync(path.join(projectDir, SPEC_FILE)) && fs.existsSync(path.join(projectDir, DATA_FILE));

        fs.writeFileSync(path.join(projectDir, 'CLAUDE.md'), withKnowledge(CLAUDE_MD + '\n## Tweak Task\nRead all existing files first. Make only the changes needed. Keep the app fully functional.\n', req.body.knowledge));

        if (isSSE) res.write(`data: ${JSON.stringify({ type: 'status', phase: 'generate', message: 'Applying changes', detail: tweakDescription.substring(0, 60), progressPercent: 20 })}\n\n`);

        // when words are an allowed reply, the person's message is not presented as a change order
        const tweakPrompt = direct && req.body.answer === true ? tweakDescription.trim() : `The creator wants this change to their web app:\n\n"${tweakDescription.trim()}"\n\nRead all existing files first, then make ONLY the changes needed. Keep everything working.`;

        const result = slidesEdit
            ? await runSlides({ kind: 'tweak', prompt: tweakDescription, projectDir, requestId })
            : dashEdit
            ? await runDash({ kind: 'tweak', prompt: tweakDescription, projectDir, requestId })
            : direct
            ? await runDirect({ kind: 'tweak', stages, prompt: tweakPrompt, words: tweakDescription, projectDir, projectId, requestId, notes: req.body.notes === true, answer: req.body.answer === true, nochange: req.body.nochange === true, bestDefault: req.body.bestDefault === true, knowledge: req.body.knowledge, referenceImage: typeof req.body.referenceImage === 'string' ? req.body.referenceImage : null, retryAttempt: req.body.retryAttempt, effort: req.body.effort, editRepairs: req.body.editRepairs === true, stallWatch: req.body.stallWatch === true })
            : await runClaudeCommand(claudePath, tweakPrompt, projectDir, requestId, 12);
        outcome.run = result;

        if (result.reply) {
            outcome.delivered = true;
            return sendResult({ type: 'reply', reply: result.reply, ...(result.nothingChanged && { nothingChanged: true }) }); // nothing was changed: no commit, no bundle
        }

        if (slidesEdit && !result.success) return sendError('Could not apply the change to the slides. Please try again.');
        if (dashEdit && !result.success) return sendError('Could not apply the change to the dashboard. Please try again.');
        if (direct && !result.success) {
            const tooLong = result.cause !== 'scan_failed' && (ranOutOfTime(result) || Date.now() - startTime > CHANGE_SLOW_MS);
            return sendError(tooLong ? CHANGE_TOO_LONG_MESSAGE : userMessageForCause(result.cause, 'Could not apply the change. Please try again.'));
        }
        if (!result.success && result.quotaError) {
            return sendError(getQuotaErrorMessage());
        }

        if (isSSE) res.write(`data: ${JSON.stringify({ type: 'status', phase: 'package', message: 'Saving changes', progressPercent: 90 })}\n\n`);

        let commitSha = null;
        try { commitSha = gitCommitAndPush(projectDir, `Tweak: ${tweakDescription.substring(0, 200)}`); } catch (err) { console.error(`[${requestId}] Git push failed: ${err.message}`); }
        if (commitSha) committed = true;

        const zip = await zipProjectFolder(projectDir);
        const files = listProjectFiles(projectDir);
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(`[${requestId}] Tweak complete in ${elapsed}s`);

        outcome.delivered = true;
        sendResult({ success: true, ...(result.unchanged && { unchanged: true }), bundle: zip.base64, bundleSize: zip.sizeBytes, files, commitSha, generationTime: elapsed, generator: direct ? 'direct' : 'claude', model: result.model || null, ...(result.speed && { speed: { ...result.speed, fixes: result.fixes || 0, edits: result.edits || null, effort: changeEffort(req.body.effort), editRepairs: req.body.editRepairs === true, stallWatch: req.body.stallWatch === true, ...(result.attempts?.find?.((a) => a?.editWhy) && { editWhy: result.attempts.find((a) => a?.editWhy).editWhy }), ...(result.attempts?.some?.((a) => a?.missedEdits) && { missedEdits: result.attempts.find((a) => a?.missedEdits).missedEdits }) } }), ...(result.notes && { notes: result.notes }), ...(slidesEdit ? { outputType: 'slides' } : dashEdit ? { outputType: 'dashboard' } : nextStepsOf(projectDir, { requested: req.body.nextSteps === true, request: tweakDescription, notes: result.notes })) });
    } catch (error) {
        console.error(`[${requestId}] Tweak error:`, error.message);
        sendError('Internal error during tweak.');
    } finally {
        outcome.finish();
        stages.stop();
        releaseSlot();
        if (projectDir) setTimeout(() => cleanupProjectFolder(projectDir), 120000);
    }
});

// ============================================
// GET /versions/:repoName
// ============================================

app.get('/versions/:repoName', authMiddleware, async (req, res) => {
    if (!GITHUB_PAT) return res.status(503).json({ error: 'Git not configured' });
    try {
        const commits = await getGitCommitHistory(req.params.repoName, parseInt(req.query.limit) || 20);
        res.json({ success: true, versions: commits });
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch version history' });
    }
});

// ============================================
// RiddleVerse game endpoints under /game/* (direct generator only; VibeBuild routes above and below are untouched)
// ============================================

registerSlidesRoutes(app, { authMiddleware, slot: { acquire: () => (slots.full() ? null : slots.acquire()) } });
registerDashRoutes(app, {
    authMiddleware, projectsDir: PROJECTS_DIR, writeFiles, zip: zipProjectFolder, list: listProjectFiles, cleanup: cleanupProjectFolder,
    commit: (dir, message) => gitCommitAndPush(dir, message),
    checkout: (repoName, projectDir) => { // the same checkout as /quick-edit: the repo's files at the project folder's top
        gitClone(repoName, projectDir + '/repo');
        const repoDir = path.join(projectDir, 'repo');
        for (const file of fs.readdirSync(repoDir)) { if (file !== '.git') fs.renameSync(path.join(repoDir, file), path.join(projectDir, file)); }
        fs.renameSync(path.join(repoDir, '.git'), path.join(projectDir, '.git'));
        fs.rmSync(repoDir, { recursive: true, force: true });
    },
});

registerGameRoutes(app, {
    authMiddleware, llm: directLlm, models: DIRECT_MODELS, timeouts: DIRECT_MODEL_TIMEOUTS, makeOutcome, zipProjectFolder, listProjectFiles, unzipBundle, projectsDir: PROJECTS_DIR,
    deadlineMs: parseInt(process.env.DIRECT_DEADLINE_MS || '480000', 10),
    slot: (() => { const held = []; return { acquire: () => { if (slots.full()) return false; held.push(slots.acquire()); return true; }, release: () => { const r = held.pop(); if (r) r(); } }; })(),
    git: { pat: GITHUB_PAT, clone: gitClone, commitAndPush: gitCommitAndPush, init: initProjectRepo, history: getGitCommitHistory },
});

// ============================================
// GET /bundle/:repoName
// ============================================

app.get('/bundle/:repoName', authMiddleware, async (req, res) => {
    if (!isSafeRepoName(req.params.repoName)) return res.status(400).json({ error: 'invalid repository name' });
    if (!GITHUB_PAT) return res.status(503).json({ error: 'Git not configured' });
    const tmpDir = path.join(os.tmpdir(), `bundle-${crypto.randomUUID()}`);
    try {
        // ?sha=<commit>: the files as they were at that version (checkpoint preview); nothing is committed or pushed
        const sha = typeof req.query.sha === 'string' && req.query.sha ? req.query.sha : null;
        if (sha && !isCommitSha(sha)) return res.status(400).json({ error: 'invalid id' });
        fs.mkdirSync(tmpDir, { recursive: true });
        const projectDir = path.join(tmpDir, 'project');
        if (sha) {
            gitClone(req.params.repoName, projectDir);
            if (!gitOps.hasCommit(projectDir, sha)) return res.status(404).json({ error: 'Version not found' });
            gitOps.restoreTree(projectDir, sha);
        } else {
            gitOps.shallowClone(req.params.repoName, `${tmpDir}/project`);
        }
        const gitDir = path.join(projectDir, '.git');
        if (fs.existsSync(gitDir)) fs.rmSync(gitDir, { recursive: true, force: true });
        const zip = await zipProjectFolder(projectDir);
        res.json({ success: true, bundle: zip.base64, bundleSize: zip.sizeBytes });
    } catch (error) {
        // A project whose repository is gone (or was never pushed) is not a server fault: 404, and every caller falls back to the stored bundle.
        const why = scrub(`${error?.stderr ?? ''} ${error?.message ?? ''}`);
        if (/repository not found|repository '[^']*' not found/i.test(why)) return res.status(404).json({ error: 'Repository not found' });
        console.error(`[bundle] ${why.replace(/\s+/g, ' ').slice(-300)}`);
        res.status(500).json({ error: 'Failed to fetch bundle' });
    } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
});

// ============================================
// DELETE /repo/:repoName  (account deletion)
// Deletes the app's private repo. 200 { deleted } also when the repo was already gone; any other outcome is an error so the
// caller can retry. Only app-<projectId> repos in the configured org can be named.
// ============================================

app.delete('/repo/:repoName', authMiddleware, async (req, res) => {
    if (!GITHUB_PAT) return res.status(503).json({ error: 'Git not configured' });
    const out = await deleteAppRepo({ pat: GITHUB_PAT, org: GITHUB_ORG, repoName: req.params.repoName });
    if (out.ok) return res.json({ success: true, deleted: !out.alreadyGone, alreadyGone: out.alreadyGone });
    console.warn(`[repo-delete] GitHub answered ${out.status || 'no response'}`);   // status only: no repo name, no user data
    res.status(out.status === 400 ? 400 : 502).json({ error: 'Failed to delete repo' });
});

// ============================================
// POST /build-apk
// ============================================

function deriveAppName(rawName) {
    let name = rawName.trim()
        .replace(/^(build|create|make|design|develop)\s+(a|an|the|me\s+a|me\s+an)?\s*/i, '')
        .replace(/\s+(with|that|where|which|for|using|featuring|including)\s+.*/i, '');
    name = name.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ').substring(0, 30).trim();
    if (!name || name.length < 2) name = 'My App';
    return name.replace(/[<>&"']/g, '');
}

const WORKER_DIR = path.dirname(new URL(import.meta.url).pathname);
const APK_TEMPLATE_DIR = process.env.APK_TEMPLATE_DIR || path.join(WORKER_DIR, 'apk-template');
const APK_TEMPLATE_DIR_CAPACITOR = process.env.APK_TEMPLATE_DIR_CAPACITOR || path.join(WORKER_DIR, 'apk-template-capacitor');
let activeApkBuilds = 0;
class BuildInputError extends Error {}

app.post('/build-apk', authMiddleware, async (req, res) => {
    const { projectId, bundle, appName, host, shell } = req.body;
    if (!bundle) return res.status(400).json({ error: 'bundle is required' });
    if (host !== undefined && !validApkHost(host)) return res.status(400).json({ error: 'host must be a vibebuild.cc subdomain' });
    // shell: 'legacy' (default, the WebView shell) or 'capacitor' (opt-in, serves the bundle at https://<host>/ and bridges vibe.device)
    if (shell !== undefined && shell !== 'legacy' && shell !== 'capacitor') return res.status(400).json({ error: "shell must be 'legacy' or 'capacitor'" });
    const capacitor = shell === 'capacitor';
    if (capacitor && host === undefined) return res.status(400).json({ error: 'host is required for the capacitor shell' });
    if (!appName) return res.status(400).json({ error: 'appName is required' });
    if (activeApkBuilds >= 1) return res.status(429).json({ error: 'APK build queue full. Try again in a minute.' });

    activeApkBuilds++;
    const buildId = `apk-${(projectId || 'x').substring(0, 8)}`;
    const tmpDir = path.join(os.tmpdir(), `apk-build-${crypto.randomUUID()}`);
    let needs = { camera: false, location: false };

    try {
        fs.mkdirSync(tmpDir, { recursive: true });
        execSync(`cp -r ${capacitor ? APK_TEMPLATE_DIR_CAPACITOR : APK_TEMPLATE_DIR}/. ${tmpDir}/`, { stdio: 'pipe' });

        // Capacitor serves www from assets/public; its config (assets/capacitor.config.json) is never taken from the bundle.
        const assetsDir = path.join(tmpDir, 'app', 'src', 'main', 'assets');
        const webDir = capacitor ? path.join(assetsDir, 'public') : assetsDir;
        fs.mkdirSync(webDir, { recursive: true });
        unzipBundle(bundle, webDir);
        if (capacitor) {
            if (!fs.existsSync(path.join(webDir, 'index.html'))) throw new BuildInputError('the bundle has no index.html at its root');
            const cfgPath = path.join(assetsDir, 'capacitor.config.json');
            fs.writeFileSync(cfgPath, applyCapacitorHost(fs.readFileSync(cfgPath, 'utf-8'), host));
            // Camera and location are declared only when the app's own files call them.
            needs = detectDeviceUse(webDir);
            const manifestPath = path.join(tmpDir, 'app', 'src', 'main', 'AndroidManifest.xml');
            fs.writeFileSync(manifestPath, applyManifestPermissions(fs.readFileSync(manifestPath, 'utf-8'), needs));
        }

        const stringsPath = path.join(tmpDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
        const cleanAppName = deriveAppName(appName);
        let stringsXml = fs.readFileSync(stringsPath, 'utf-8').replace('VibeBuild App', cleanAppName);
        if (host !== undefined && !capacitor) stringsXml = applyApkHost(stringsXml, host);
        fs.writeFileSync(stringsPath, stringsXml);

        const appGradle = path.join(tmpDir, 'app', 'build.gradle.kts');
        const appIdSuffix = 'a' + (projectId || 'app').replace(/[^a-zA-Z0-9]/g, '').substring(0, 20).toLowerCase();
        // versionCode from the build time, so an export always installs over an older export of the same app, whichever shell either used
        fs.writeFileSync(appGradle, applyVersionCode(fs.readFileSync(appGradle, 'utf-8').replace('applicationId = "com.vibebuild.export"', `applicationId = "com.vibebuild.app.${appIdSuffix}"`), exportVersionCode()));

        console.log(`[${buildId}] Building APK for "${cleanAppName}"...`);
        execSync('./gradlew assembleRelease', {
            cwd: tmpDir, stdio: ['pipe', 'pipe', 'pipe'], timeout: 180000,
            env: { ...process.env, ANDROID_HOME: '/opt/android-sdk', JAVA_HOME: '/usr/lib/jvm/java-17-openjdk-amd64', PATH: `${process.env.PATH}:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools` }
        });

        const apkPath = path.join(tmpDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
        if (!fs.existsSync(apkPath)) throw new Error('APK not found after build');
        if (capacitor) {
            // Fails closed: an APK whose permissions cannot be read, or that has any beyond the allow-list, is not returned.
            const perms = checkApk(apkPath, process.env, needs);
            if (!perms.ok) throw new Error(`permission check failed: ${perms.violations.join('; ')}`);
            // And who signed it: one signer, the export key when its fingerprint is configured (APK_SIGNER_SHA256).
            verifySigner(apkPath);
        }
        const apkBuffer = fs.readFileSync(apkPath);
        console.log(`[${buildId}] APK ready: ${(apkBuffer.length / 1024 / 1024).toFixed(1)}MB`);
        res.json({ success: true, apk: apkBuffer.toString('base64'), apkSize: apkBuffer.length });
    } catch (error) {
        console.error(`[${buildId}] APK build failed:`, error.message);
        if (error instanceof BuildInputError) return res.status(400).json({ error: error.message });
        res.status(500).json({ error: `APK build failed: ${error.message}` });
    } finally {
        activeApkBuilds--;
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
});

// ============================================
// POST /build-aab   (Google Play bundle, signed with the creator's upload key; Play App Signing keeps the app signing key)
// Body: { projectId, bundle, appName, host, packageName, key?: { jks (base64), password, alias } }
//   no key  -> first export: a new upload key is made for this build only. Returns a zip of app-release.aab, upload-key.jks, README.txt.
//   key     -> update: signed with the creator's key. Returns a zip of app-release.aab and README.txt (no secrets in it).
// Always the Capacitor shell, at Google Play's target API level. Shares the single APK build slot. The key and its password exist only
// in a 0700 temp folder for this request (wiped in finally) and in the Gradle/keytool environment; they are never logged or stored.
// ============================================

const AAB_TARGET_SDK = parseInt(process.env.AAB_TARGET_SDK || String(PLAY_TARGET_SDK), 10) || PLAY_TARGET_SDK;

app.post('/build-aab', authMiddleware, async (req, res) => {
    const { projectId, bundle, appName, host, packageName, key } = req.body || {};
    if (!bundle || typeof bundle !== 'string') return res.status(400).json({ error: 'bundle is required', code: 'bad_request' });
    if (!appName) return res.status(400).json({ error: 'appName is required', code: 'bad_request' });
    if (!validApkHost(host)) return res.status(400).json({ error: 'host must be a vibebuild.cc subdomain', code: 'bad_request' });
    const pkgProblem = packageNameProblem(packageName, projectId);
    if (pkgProblem) return res.status(400).json({ error: 'invalid package name', code: 'package_invalid', reason: pkgProblem });
    if (key !== undefined && key !== null && typeof key !== 'object') return res.status(400).json({ error: 'The key or its password is not right.', code: 'key_invalid' });
    const firstExport = !key;
    if (activeApkBuilds >= 1) return res.status(429).json({ error: 'APK build queue full. Try again in a minute.', code: 'busy' });

    activeApkBuilds++;
    const started = Date.now();
    const buildId = `aab-${String(projectId || 'x').substring(0, 8)}`;
    let root = null;
    try {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'aab-build-')); // mkdtemp: mode 0700, owner only
        fs.chmodSync(root, 0o700);
        const keyDir = path.join(root, 'key');
        fs.mkdirSync(keyDir, { mode: 0o700 });
        const tmpDir = path.join(root, 'project');
        fs.mkdirSync(tmpDir, { mode: 0o700 });

        const cleanAppName = deriveAppName(String(appName));
        let signing;
        try { signing = firstExport ? generateUploadKey(keyDir, cleanAppName) : useCreatorKey(keyDir, key); }
        catch (e) {
            if (e instanceof KeyInvalidError) return res.status(400).json({ error: 'The key or its password is not right.', code: 'key_invalid' });
            throw new Error('upload key could not be made');
        }

        execSync(`cp -r ${APK_TEMPLATE_DIR_CAPACITOR}/. ${tmpDir}/`, { stdio: 'pipe' });
        const assetsDir = path.join(tmpDir, 'app', 'src', 'main', 'assets');
        const webDir = path.join(assetsDir, 'public');
        fs.mkdirSync(webDir, { recursive: true });
        unzipBundle(bundle, webDir);
        if (!fs.existsSync(path.join(webDir, 'index.html'))) throw new BuildInputError('the bundle has no index.html at its root');
        const cfgPath = path.join(assetsDir, 'capacitor.config.json');
        fs.writeFileSync(cfgPath, applyCapacitorHost(fs.readFileSync(cfgPath, 'utf-8'), host));
        const needs = detectDeviceUse(webDir);
        const manifestPath = path.join(tmpDir, 'app', 'src', 'main', 'AndroidManifest.xml');
        fs.writeFileSync(manifestPath, applyManifestPermissions(fs.readFileSync(manifestPath, 'utf-8'), needs));
        const stringsPath = path.join(tmpDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
        fs.writeFileSync(stringsPath, fs.readFileSync(stringsPath, 'utf-8').replace('VibeBuild App', cleanAppName));

        const versionCode = exportVersionCode();
        const appGradle = path.join(tmpDir, 'app', 'build.gradle.kts');
        fs.writeFileSync(appGradle, applyTargetSdk(applyVersionCode(applyPackageName(fs.readFileSync(appGradle, 'utf-8'), packageName), versionCode), AAB_TARGET_SDK));
        // AGP 8.7 warns on a compileSdk newer than it was tested with; the build itself is fine.
        fs.appendFileSync(path.join(tmpDir, 'gradle.properties'), `\nandroid.suppressUnsupportedCompileSdk=${AAB_TARGET_SDK}\n`);

        console.log(`[${buildId}] Building AAB (${firstExport ? 'first' : 'update'}) for "${cleanAppName}"...`);
        // The template reads the signing settings from these three variables; here they name the creator's key, never the shared export
        // key. --no-daemon: no long-lived Gradle process keeps this environment after the build. --no-build-cache: no signed output is cached.
        execSync('./gradlew --no-daemon --no-build-cache bundleRelease', {
            cwd: tmpDir, stdio: ['pipe', 'pipe', 'pipe'], timeout: 300000,
            env: { ...process.env, ANDROID_HOME: '/opt/android-sdk', JAVA_HOME: '/usr/lib/jvm/java-17-openjdk-amd64', PATH: `${process.env.PATH}:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools`,
                APK_KEYSTORE_PATH: signing.jksPath, APK_KEYSTORE_PASSWORD: signing.password, APK_KEY_ALIAS: signing.alias },
        });

        const aabPath = path.join(tmpDir, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab');
        if (!fs.existsSync(aabPath)) throw new Error('AAB not found after build');
        // Permissions: the merged release manifest must declare exactly the allow-list (fails closed when it cannot be read).
        const merged = findMergedManifest(tmpDir);
        if (!merged) throw new Error('permission check failed: merged manifest not found');
        const perms = checkPermissions(manifestPermissionText(fs.readFileSync(merged, 'utf-8'), packageName), needs);
        if (!perms.ok) throw new Error(`permission check failed: ${perms.violations.join('; ')}`);
        // Signature: jarsigner must verify it, and the one signer must be the upload key.
        verifyAab(aabPath, signing.sha256);

        const aab = fs.readFileSync(aabPath);
        const readme = buildReadme({ appName: cleanAppName, packageName, versionCode, sha256: signing.sha256, targetSdk: AAB_TARGET_SDK, alias: signing.alias, password: signing.password, firstExport });
        const files = [{ name: 'app-release.aab', data: aab }];
        if (firstExport) files.push({ name: 'upload-key.jks', data: fs.readFileSync(signing.jksPath) });
        files.push({ name: 'README.txt', data: Buffer.from(readme, 'utf8') });
        const zip = zipFiles(files);
        const buildTime = Math.round((Date.now() - started) / 1000);
        console.log(`[${buildId}] AAB ready: ${(aab.length / 1024 / 1024).toFixed(1)}MB in ${buildTime}s`);
        res.json({ success: true, kind: firstExport ? 'first' : 'update', file: zip.toString('base64'), fileSize: zip.length, aabSize: aab.length,
            packageName, versionCode, targetSdk: AAB_TARGET_SDK, certificateSha256: colonHex(signing.sha256), buildTime });
    } catch (error) {
        // error.message only: Gradle's own output (which could echo settings) is never logged or returned
        const msg = String(error?.message || 'failed').split('\n')[0].substring(0, 200);
        console.error(`[${buildId}] AAB build failed:`, error?.status !== undefined ? `gradle exited ${error.status}` : msg);
        if (error instanceof BuildInputError) return res.status(400).json({ error: msg, code: 'bad_request' });
        res.status(500).json({ error: 'The Google Play bundle could not be built.', code: 'build_failed' });
    } finally {
        activeApkBuilds--;
        if (root) try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
    }
});

// ============================================
// Start
// ============================================

checkGitAvailable();


// ============================================
// POST /revert
// Restores a project to an older commit by replaying that commit's tree as
// a new commit on main. Preserves history (no destructive rewrites).
// Body: { repoName, commitSha }
// Returns: { success, commitSha (new), bundle, bundleSize }
// ============================================

app.post('/revert', authMiddleware, async (req, res) => {
    const { repoName, commitSha } = req.body;
    if (!repoName) return res.status(400).json({ error: 'repoName is required' });
    if (!commitSha) return res.status(400).json({ error: 'commitSha is required' });
    if (!isCommitSha(commitSha) || !isSafeRepoName(repoName)) return res.status(400).json({ error: 'invalid id' });
    if (!GITHUB_PAT) return res.status(503).json({ error: 'Git not configured' });

    const requestId = `revert-${repoName.substring(0, 12)}-${Date.now()}`;
    const projectDir = path.join(PROJECTS_DIR, requestId);
    fs.mkdirSync(projectDir, { recursive: true });

    try {
        // Clone the repo and lay it out the way /tweak does (files at projectDir root).
        gitClone(repoName, projectDir + '/repo');
        const repoDir = path.join(projectDir, 'repo');
        for (const file of fs.readdirSync(repoDir)) {
            if (file === '.git') continue;
            fs.renameSync(path.join(repoDir, file), path.join(projectDir, file));
        }
        fs.renameSync(path.join(repoDir, '.git'), path.join(projectDir, '.git'));
        fs.rmSync(repoDir, { recursive: true, force: true });

        // Make sure the target sha exists locally.
        if (!gitOps.hasCommit(projectDir, commitSha)) {
            return res.status(400).json({ error: `Commit ${commitSha.substring(0, 7)} not found in repo` });
        }

        // Replay the target tree onto the index + working tree, leaving HEAD on
        // main. The next commit becomes a forward-revert: new commit on main
        // whose tree equals the older version. Avoids destructive history.
        gitOps.restoreTree(projectDir, commitSha);

        const short = commitSha.substring(0, 7);
        const newSha = gitCommitAndPush(projectDir, `Revert to ${short}`);

        const zip = await zipProjectFolder(projectDir);
        console.log(`[${requestId}] Reverted to ${short} (new commit ${(newSha || '').substring(0, 7)})`);

        res.json({
            success: true,
            commitSha: newSha || commitSha,
            bundle: zip.base64,
            bundleSize: zip.sizeBytes
        });
    } catch (err) {
        console.error(`[${requestId}] Revert failed:`, err.message);
        res.status(500).json({ error: `Revert failed: ${err.message}` });
    } finally {
        setTimeout(() => cleanupProjectFolder(projectDir), 120000);
    }
});

// ============================================
// POST /quick-edit: point-and-click edit without AI (lib/quickEdit.js). The API checks the owner and its switch (QUICK_EDIT_ENABLED);
// here the picked element's text, colour, background or size is written into the app's HTML, committed and packed like a change.
// 409 not_editable when the element is not found exactly once as plain HTML text (the client then offers the AI change).
// ============================================
let quickEditsRunning = 0;
function htmlFilesOf(dir) {
    const out = {};
    const walk = (d, rel) => {
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
            if (ent.name === '.git' || ent.name === 'node_modules' || ent.name.startsWith('._')) continue;
            const abs = path.join(d, ent.name); const r = rel ? `${rel}/${ent.name}` : ent.name;
            if (ent.isDirectory()) walk(abs, r);
            else if (/\.html?$/i.test(ent.name) && Object.keys(out).length < QUICK_LIMITS.maxFiles && fs.statSync(abs).size <= QUICK_LIMITS.maxFileBytes) out[r] = fs.readFileSync(abs, 'utf8');
        }
    };
    walk(dir, '');
    return out;
}
app.post('/quick-edit', authMiddleware, async (req, res) => {
    const { projectId, repoName, element, set } = req.body || {};
    if (!repoName || !isSafeRepoName(repoName) || (projectId != null && !isSafeId(projectId))) return res.status(400).json({ error: 'invalid id', code: 'bad_request' });
    if (!element || typeof element !== 'object' || !set || typeof set !== 'object') return res.status(400).json({ error: 'element and set are required', code: 'bad_request' });
    if (!GITHUB_PAT) return res.status(503).json({ error: 'Git not configured', code: 'unavailable' });
    if (quickEditsRunning >= 4) return res.status(429).json({ error: 'Worker busy.', code: 'busy' });
    quickEditsRunning++;
    const t0 = Date.now();
    const requestId = `quick-${String(projectId || 'x').substring(0, 8)}-${t0}`;
    const projectDir = path.join(PROJECTS_DIR, requestId);
    try {
        fs.mkdirSync(projectDir, { recursive: true });
        gitClone(repoName, projectDir + '/repo');
        const repoDir = path.join(projectDir, 'repo');
        for (const file of fs.readdirSync(repoDir)) {
            if (file === '.git') continue;
            fs.renameSync(path.join(repoDir, file), path.join(projectDir, file));
        }
        fs.renameSync(path.join(repoDir, '.git'), path.join(projectDir, '.git'));
        fs.rmSync(repoDir, { recursive: true, force: true });

        const html = htmlFilesOf(projectDir);
        const r = applyQuickEdit(html, element, set);
        if (!r.ok) {
            console.log(`[${requestId}] Quick edit refused: ${r.code}`);
            return res.status(r.code === 'bad_request' ? 400 : 409).json({ error: r.code, code: r.code });
        }
        if (r.html === html[r.file]) return res.json({ success: true, unchanged: true, file: r.file });
        fs.writeFileSync(path.join(projectDir, r.file), r.html);
        const commitSha = gitCommitAndPush(projectDir, `Quick edit: ${r.summary}`.slice(0, 200));
        if (!commitSha) return res.status(503).json({ error: 'Could not save the edit', code: 'save_failed' });
        const zip = await zipProjectFolder(projectDir);
        console.log(`[${requestId}] Quick edit ${r.file} in ${Date.now() - t0} ms (commit ${commitSha.substring(0, 7)})`);
        res.json({ success: true, file: r.file, page: Buffer.from(r.html).toString('base64'), commitSha, bundle: zip.base64, bundleSize: zip.sizeBytes, files: listProjectFiles(projectDir), ms: Date.now() - t0 });
    } catch (err) {
        console.error(`[${requestId}] Quick edit failed:`, err.message);
        if (!res.headersSent) res.status(500).json({ error: 'Could not save the edit', code: 'save_failed' });
    } finally {
        quickEditsRunning--;
        setTimeout(() => cleanupProjectFolder(projectDir), 120000);
    }
});

// WORKER_HOST=127.0.0.1 keeps the worker behind the proxy on the same machine; unset listens on every interface.
app.listen(PORT, process.env.WORKER_HOST || undefined, () => {
    let cliPath = 'NOT FOUND';
    try { cliPath = findClaudeCLI(); } catch {}
    console.log(`VibeCoder Worker running on http://localhost:${PORT}`);
    console.log(`Claude CLI: ${cliPath}`);
    console.log(`Projects: ${PROJECTS_DIR}`);
    console.log(`Max concurrent: ${MAX_CONCURRENT}`);
    console.log(`GitHub PAT: ${GITHUB_PAT ? '***configured***' : 'NOT SET'}`);
    console.log(`Git available: ${checkGitAvailable()}`);
});
