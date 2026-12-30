// First-party usage events (table app_events). Answers "where do people drop off and why" without any third-party SDK.
//
// Rules this module enforces in code, not by convention:
//   - the event name must be on EVENTS;
//   - props are copied key by key through a validator per key (a closed enum, a bounded number or a boolean), so a prompt, an
//     email, an error message or any other free text cannot be stored even if a caller passes it by mistake;
//   - user_id must look like an id (letters, digits, `_ . : -`), so an email address is refused;
//   - emit() never throws and never makes the caller wait: it validates, hands the insert to the background with a timeout,
//     drops the event when too many inserts are already pending, and backs off when the table is missing (migration not applied).

import { REFUSAL_REASONS } from './refusalReasons.js';
import { PROMPT_SOURCES, CHIP_IDS, CHIP_LOCALES, PROMPT_LANGS, LANDING_ARMS } from './promptTags.js';
import { PROMPT_SCRIPTS } from './promptLanguage.js';
import { FAIL_CAUSES } from './autoRetry.js';
import { AAB_KINDS, AAB_RESULTS } from './aabExport.js';

export const EVENTS = Object.freeze([
    'signup_completed',
    'login',
    'build_started',
    'build_ready',
    'build_failed',
    'build_refused', // a build, retry, tweak or fork the API refused before doing it (lib/buildRefusal.js), with props.reason
    'tweak_started',
    'tweak_ready',
    'tweak_failed',
    // A build or change failed on the worker and was sent again automatically (lib/autoRetry.js, AUTO_RETRY_ENABLED). One row per failed try
    // that was retried, with props.build_kind, error_code, fail_cause and attempt (the try that failed), so failures stay counted.
    'auto_retry',
    'publish',
    'unpublish',
    'rate_limited',
    'paywall_or_cap_shown',
    'project_deleted',
    'account_deleted',
    'first_build_survey',
    // Chat-channel promotion inside the app (Telegram banner, Create card, post-build button, Account row). One row per
    // impression / tap / dismissal, with props.surface and props.lang. Written by POST /api/events/promo.
    'promo_impression',
    'promo_tap',
    'promo_dismiss',
    // Return and reach. app_open: a signed-in person's first request of a UTC day (lib/activity.js). push_token_registered:
    // an app uploaded its device token. push_result: what happened to one notice (services/pushService.js). push_opened: a notice was tapped.
    'app_open',
    'push_token_registered',
    'push_result',
    'push_opened',
    // The same notice split by result: push_sent, or push_failed with props.push_fail_reason (services/pushService.js failReason).
    'push_sent',
    'push_failed',
    // First-build path to publish and tweak (docs/first-build-next-step.md). first_build_completed: the person's first ready build, written by the
    // server (lib/buildEvents.js). The *_prompt_* events are the Android next-step card and the next-day reminder, written by POST /api/events/next-step.
    // tweak_submitted: a change request accepted by the server, with props.via (suggestion | typed | fix_error | security_fix: the publish sheet's "Fix it"). A publish is the existing `publish` event.
    'first_build_completed',
    'publish_prompt_shown',
    'publish_prompt_tapped',
    'tweak_prompt_shown',
    'tweak_prompt_tapped',
    'tweak_submitted',
    // "Ask, then build" (lib/askFlow.js). question_shown: a new build came back as a question instead of an app. Then one of: an option was
    // chosen (props.option_index), the person typed their own answer, or it was left unanswered for a day. The build that follows an answer
    // is build_started / build_ready / build_failed with build_kind 'answer'.
    'question_shown',
    'question_option_chosen',
    'question_free_text',
    'question_abandoned',
    // An Android question still open after 30 minutes (lib/askFlow.js AUTO_ANSWER_AFTER_MS): built with its first option
    // (props.duration_ms = how long it waited), or closed because the person had started another build after it.
    'question_auto_answered',
    'question_superseded',
    'tweak_timing', // where the time of one finished change went (ms_* props); emitted after the result reached the person
    'best_default_used', // BEST_DEFAULT_ENABLED: a build went ahead on the builder's most likely meaning (assumed: whether it said what it assumed)
    // Questions that don't stop the build (lib/openQuestions). open_questions_sent: a new build went out with open questions (props.count,
    // ids as a comma list of catalogue ids, never the words). open_question_answered: props.id, props.how keep | option | text.
    'open_questions_sent',
    'open_question_answered',
    // A greeting or a question was answered in words (lib/collabFlow.js): nothing was built or changed, and nothing was counted.
    'answer_shown',
    // A finished build or change went out with the builder's notes (what it did, what was not checked, a next step) to a client
    // that can show them. props.unchanged: a change that left every file as it was. The words are never stored.
    'notes_sent',
    // Next-step suggestions after a build or change (lib/collabFlow.js, worker/lib/nextsteps.js). next_steps_sent: the API gave them to a client
    // that can show them (props.count, source, build_kind); next_steps_shown / next_step_tapped: the client showed them / the person tapped one
    // (POST /api/events/next-step; props.slot, idea); next_steps_followup: a change request arrived for the project within 10 minutes of
    // sending them (props.via next_step_chip or typed). The words are never stored, only the closed idea id.
    'next_steps_sent',
    'next_steps_shown',
    'next_step_tapped',
    'next_steps_followup',
    // Notifications that suggest next steps for an existing project (scripts/next-step-notify.mjs, routes/suggestions.routes.js). _sent: one was
    // sent (props.channel push or email, count of ideas); _opened: the person tapped it (first time only); next_step_switch: a switch was turned
    // on or off (props.scope account or project, enabled, switch_via app, email_link or push_action). Ids and closed codes only, never words.
    'next_step_notification_sent',
    'next_step_notification_opened',
    'next_step_switch',
    // The maker saw an error their app threw in the preview (POST /api/events/preview-error). A tap on "Fix this" is the change itself:
    // tweak_submitted / tweak_ready / tweak_failed with props.via fix_error. No error text is stored.
    'preview_error_shown',
    // A change that needed none: the builder said so, or sent the files back as they were. Not a failure, and given back.
    'tweak_unchanged',
    // Reach (names only, no content). code_viewed / zip_downloaded: a project's files were opened in the code view or downloaded as a ZIP
    // (routes/codeAccess.routes.js). domain_added: a custom address was added to a project. domain_verified: its address checked out and
    // it went live. pwa_installed: a visitor installed a published app to their home screen (the app's own page reports it).
    // Plan first (2026-12-21). plan_edited: a build started from an outline the person changed (lib/editedPlan.js). change_plan_shown:
    // the steps for a big change were shown (props.steps count). Counts only, never words.
    'plan_edited',
    'change_plan_shown',
    // Project knowledge (lib/projectKnowledge.js). knowledge_saved: the maker saved or cleared their instructions (props.chars, cleared);
    // knowledge_sent: a change went to the worker with them (props.chars).
    'knowledge_saved',
    'knowledge_sent',
    // Checkpoints: an older version was opened for a look before restoring (GET /:id/versions/:sha/bundle).
    'version_previewed',
    'code_viewed',
    'zip_downloaded',
    // Slides (lib/slides.js, SLIDES_MODE_ENABLED): a deck was downloaded; props.format pptx or pdf, props.count slides. No words.
    'slides_exported',
    // Dashboard from a spreadsheet (lib/dataDash.js, DATA_DASH_ENABLED): props.dash_action build|refresh, props.dash_result (ok or a refusal
    // code), props.rows_bucket, props.chart_count (refresh only: a new build's charts are counted on the worker). No names, no values.
    'data_dash',
    // Quick edit (routes/quickEdit.routes.js, QUICK_EDIT_ENABLED): a point-and-click edit saved without AI. props.edit_result, props.edit_parts
    // (which of text, colour, background, size), props.duration_ms. No words, no colours.
    'quick_edit',
    'domain_added',
    'domain_verified',
    'pwa_installed',
    // Android app export (POST /api/projects/:id/export-apk). export_opened: the app opened the download link (POST /api/events/export-opened). Names and a few codes only.
    'export_started',
    'export_ready',
    'export_failed',
    'export_opened',
    // Google Play export (POST /api/projects/:id/export-aab, AAB_EXPORT_ENABLED): props.aab_kind first|update, props.aab_result ok or a refusal
    // code, duration_ms. Never the package name, the key or anything about it.
    'play_export',
    // The maker's data view of a published app (routes/data.routes.js). Counts only: props.count is tables opened, rows exported or rows removed,
    // props.format csv or json. Nothing of what the rows contain is stored.
    'data_panel_opened',
    'data_export',
    'data_row_deleted',
    // Language-first entry (docs/language-first-chips.md; written only when LANGUAGE_FIRST_ENABLED=true). chip_tapped: a starter chip was
    // tapped (props chip_id, lang). prompt_source / prompt_lang: written once when a new build starts, with the prompt_source / chip_id /
    // lf_lang props (closed lists in lib/promptTags.js); build_started carries the same props so a funnel needs no join.
    'chip_tapped',
    'chip_set_shown', // a chip set was shown, once per page view (the denominator for chip_tapped); props chip_set, lang
    'prompt_source',
    'prompt_lang',
    // Activation milestones (once per person: unique index app_events_milestone_once). first_project / second_project: the person's
    // first / second project row; first_build_success: their first build that finished ready. All carry the growth props below.
    'first_project',
    'second_project',
    'first_build_success',
    // Autopilot (lib/autopilot.js). autopilot_on / autopilot_off: the creator switched it on or off for an app. autopilot_gate_hit: the
    // Pro gate (AUTOPILOT_PRO_GATE) met this person: props.needs_pro true and props.surface (card, android, web, sweep, approve, api);
    // at most once per person, surface and day. The win-back offer (lib/winbackOffer.js) reads all three.
    'autopilot_on',
    'autopilot_off',
    'autopilot_gate_hit',
    // Android screens (POST /api/events/screen, 2026-12-26): the Apps, Browse and Account tabs were opened, or an app was opened from
    // Browse. One row per open, names only (props.source, app_version). The Create tab is counted by the build events.
    'apps_tab_opened',
    'browse_opened',
    'browse_app_opened',
    'account_opened',
    // Android preview and Account outcomes (POST /api/events/screen, 2026-12-27): the live preview page loaded (preview_loaded) or the
    // page itself failed to load (preview_load_failed, props.fail_kind); an Account action finished (account_action_done,
    // props.account_action) or an account deletion failed (account_delete_failed). Names only, at most one of each per page load.
    'preview_loaded',
    'preview_load_failed',
    'account_action_done',
    'account_delete_failed',
]);
const EVENT_SET = new Set(EVENTS);

export const SOURCES = Object.freeze(['web', 'android', 'ios', 'api', 'telegram', 'sms', 'whatsapp', 'slack', 'gchat']);
export const PROMPT_LENGTH_BUCKETS = Object.freeze(['lt40', '40_99', '100_249', '250_799', '800plus']);
export const BUILD_KINDS = Object.freeze(['new', 'retry', 'tweak', 'fork', 'answer']);
// Which limit was hit (rate_limited) or which plan gate was shown (paywall_or_cap_shown).
export const CAPS = Object.freeze([
    'hourly_generation', 'daily_generations', 'tweaks_per_project', 'plan_hourly', 'worker_busy', 'worker_quota',
    'tweak_tier', 'private_tier', 'fork_tier',
    // Cost guard (lib/costGuard.js, lib/costDecisions.js): refused in enforce mode, WOULD be refused in report mode (props.mode).
    'ip_limit', 'user_hourly', 'user_daily', 'daily_capacity', 'paused', 'budget_unavailable', 'auth_required', 'identity_mismatch', 'auth_unavailable', 'plan',
]);
export const GUARD_ROUTES = Object.freeze(['generate', 'retry', 'tweak', 'plan', 'ideas', 'apk', 'revert', 'save', 'fork', 'read', 'preview', 'register']);
export const GUARD_MODES = Object.freeze(['report', 'enforce']);
// Where a channel promotion was shown. The start payloads the bot sees for the same surfaces: banner=app, create_card=app_card,
// post_build=app_build, account_row=app_settings, web_home=web_home, web_connect=web_connect (the two web ones are measured in Gaugemint).
export const PROMO_SURFACES = Object.freeze(['banner', 'create_card', 'post_build', 'account_row', 'web_home', 'web_connect']);
// Where the Autopilot Pro gate met someone (autopilot_gate_hit); the same list as GATE_SURFACES in lib/autopilot.js.
export const AUTOPILOT_GATE_SURFACES = Object.freeze(['card', 'android', 'web', 'sweep', 'approve', 'api']);
export const SURVEY_CHOICES = Object.freeze(['game_or_fun', 'personal_tool', 'work_or_business', 'learning', 'just_trying', 'something_else', 'dismissed']);
// Short machine codes only: the build-failure classes (lib/buildFailure.js FAIL_CLASS) plus a few transport outcomes.
export const ERROR_CODES = Object.freeze([
    'DISPATCH_ERROR', 'WORKER_ERROR', 'NO_RESULT', 'PLAN_LLM', 'TIMEOUT_STUCK', 'RETRY_EXHAUSTED', 'UNKNOWN',
    'TIMEOUT', 'WORKER_HTTP', 'SAVE_FAILED',
]);

export const PUSH_KINDS = Object.freeze(['build_ready', 'build_failed', 'tweak_reminder', 'other']);
// via: where a next-step prompt or a publish came from (the card under a finished build, or the reminder on a later visit / notification) and
// whether a tweak was a suggested one, typed, or a "Fix this" on a preview error. category: which kind of app the suggestions were chosen for.
export const NEXT_STEP_VIA = Object.freeze(['next_step', 'reminder', 'suggestion', 'typed', 'manual', 'fix_error', 'next_step_chip', 'security_fix', 'open_question']);
export const NEXT_STEP_CATEGORIES = Object.freeze(['games', 'tools', 'sites', 'trackers']);
export const NEXT_STEP_ACTIONS = Object.freeze({
    publish_shown: 'publish_prompt_shown',
    publish_tapped: 'publish_prompt_tapped',
    tweak_shown: 'tweak_prompt_shown',
    tweak_tapped: 'tweak_prompt_tapped',
    suggest_shown: 'next_steps_shown',
    suggest_tapped: 'next_step_tapped',
});
// POST /api/events/screen { screen }: the closed list of screens the app reports, and the event each one is stored as.
export const SCREEN_EVENTS = Object.freeze({
    apps: 'apps_tab_opened', browse: 'browse_opened', browse_app: 'browse_app_opened', account: 'account_opened',
    preview_loaded: 'preview_loaded', preview_load_failed: 'preview_load_failed', account_action: 'account_action_done', account_delete_failed: 'account_delete_failed',
});
// preview_load_failed: why the preview page did not load, from the WebView's error class only (never the address or error text).
export const PREVIEW_FAIL_KINDS = Object.freeze(['network', 'timeout', 'http', 'ssl', 'other']);
// account_action_done: which Account action finished.
export const ACCOUNT_ACTIONS = Object.freeze(['manage_plan', 'language', 'telegram', 'feedback', 'rate', 'sign_out']);
export const NOTIFY_CHANNELS = Object.freeze(['push', 'email']);
export const SWITCH_SCOPES = Object.freeze(['account', 'project']);
export const SWITCH_VIA = Object.freeze(['app', 'email_link', 'push_action']);
export const PUSH_OUTCOMES = Object.freeze(['sent', 'failed', 'unregistered', 'not_configured', 'no_token']);
export const PUSH_FAIL_REASONS = Object.freeze(['no_token', 'unregistered', 'invalid_token', 'not_configured', 'auth', 'quota', 'fcm_rejected', 'fcm_unavailable', 'network']);

const oneOf = (list) => { const s = new Set(list); return (v) => (typeof v === 'string' && s.has(v) ? v : undefined); };
const intIn = (lo, hi) => (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
    const n = Math.round(v);
    return n >= lo && n <= hi ? n : undefined;
};
const bool = (v) => (typeof v === 'boolean' ? v : undefined);

const DAY_MS = 24 * 60 * 60 * 1000;
// One validator per allowed prop key. A key that is not here is dropped; a value that fails its validator is dropped.
const PROP_VALIDATORS = Object.freeze({
    duration_ms: (v) => { const n = intIn(0, Number.MAX_SAFE_INTEGER)(v); return n === undefined ? undefined : Math.min(n, DAY_MS); }, // clamped: a stuck build is "at least a day", not a bad row
    status: intIn(100, 599),
    error_code: oneOf(ERROR_CODES),
    source: oneOf(SOURCES),
    plan_step_skipped: bool,
    prompt_length_bucket: oneOf(PROMPT_LENGTH_BUCKETS),
    build_kind: oneOf(BUILD_KINDS),
    reason: oneOf(Object.keys(REFUSAL_REASONS)),
    cap: oneOf(CAPS),
    route: oneOf(GUARD_ROUTES),
    mode: oneOf(GUARD_MODES),
    count: intIn(1, 1_000_000),
    format: oneOf(['csv', 'json', 'pptx', 'pdf']),
    edit_result: oneOf(['ok', 'not_editable', 'unchanged', 'failed']),
    dash_action: oneOf(['build', 'refresh']),
    aab_kind: oneOf(AAB_KINDS),
    aab_result: oneOf(AAB_RESULTS),
    dash_result: oneOf(['ok', 'failed', 'columns_changed', 'not_a_dashboard', 'data_missing', 'data_type', 'data_too_large', 'data_unreadable', 'data_empty', 'data_too_many_rows', 'data_too_many_columns', 'data_too_big']),
    rows_bucket: oneOf(['0', '1-100', '101-1k', '1k-10k', '10k-50k']),
    chart_count: intIn(0, 8),
    edit_parts: (v) => (typeof v === 'string' && /^(?:text|colour|background|size)(?:,(?:text|colour|background|size)){0,3}$/.test(v) ? v : undefined),
    choice: oneOf(SURVEY_CHOICES),
    surface: oneOf([...PROMO_SURFACES, ...AUTOPILOT_GATE_SURFACES]),
    needs_pro: bool,
    push_kind: oneOf(PUSH_KINDS),
    push_outcome: oneOf(PUSH_OUTCOMES),
    push_fail_reason: oneOf(PUSH_FAIL_REASONS),
    notifications_enabled: bool,
    channel: oneOf(NOTIFY_CHANNELS),
    scope: oneOf(SWITCH_SCOPES),
    enabled: bool,
    switch_via: oneOf(SWITCH_VIA),
    via: oneOf(NEXT_STEP_VIA),
    category: oneOf(NEXT_STEP_CATEGORIES),
    idea: (v) => (typeof v === 'string' && /^[a-z][a-z_]{1,31}$/.test(v) ? v : undefined), // which next-step idea (a closed list in the worker)
    slot: intIn(0, 9), // which of the suggested tweaks (0 to 2 today)
    option_count: intIn(2, 4),
    option_index: intIn(0, 3),
    unchanged: bool,
    uses_backend: bool, // build_ready: the finished app signs people in or keeps records on the platform (lib/bundleBackend.js)
    fix_request: bool, // the change asked for read as a repair (lib/fixRequest.js); only this yes or no is kept
    app_version: (v) => (typeof v === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v) ? v : undefined),
    question_id: (v) => (typeof v === 'string' && /^[a-z]{1,16}\.[a-z_]{1,32}$/.test(v) ? v : undefined), // an open question's catalogue id (lib/openQuestions)
    question_ids: (v) => (typeof v === 'string' && /^[a-z]{1,16}\.[a-z_]{1,32}(?:,[a-z]{1,16}\.[a-z_]{1,32}){0,2}$/.test(v) ? v : undefined),
    answer_how: oneOf(['keep', 'option', 'text']),
    prompt_source: oneOf(PROMPT_SOURCES),
    chip_id: oneOf(CHIP_IDS),
    chip_set: oneOf(CHIP_LOCALES),
    lf_arm: oneOf(LANDING_ARMS),
    // Growth props (lib/growth.js): where and in which language. Closed shapes only, so free text cannot be stored.
    locale: (v) => (typeof v === 'string' && /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/.test(v) ? v : undefined),
    country: (v) => (typeof v === 'string' && /^[A-Z]{2}$/.test(v) ? v : undefined),
    // ISO 639-1 code, 'und', or a Latin-letter bucket: hi-Latn (Hindi/Urdu typed in Latin letters), bn-Latn, und-Latn (lib/promptLanguage.js)
    prompt_lang: (v) => (typeof v === 'string' && /^(?:[a-z]{2,3}(?:-Latn)?|und(?:-Latn)?)$/.test(v) ? v : undefined),
    lf_lang: oneOf(PROMPT_LANGS), // the language-first label (lib/promptLang.js), only while LANGUAGE_FIRST_ENABLED=true; a different vocabulary from prompt_lang
    ui_lang: (v) => (typeof v === 'string' && /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/.test(v) ? v : undefined), // the language the app was showing
    prompt_script: oneOf(PROMPT_SCRIPTS),
    internal: bool,
    lang: (v) => (typeof v === 'string' && /^(?:[a-z]{2}|zh-(?:TW|HK))$/.test(v) ? v : undefined), // the UI language the person saw, two letters
    fail_kind: (v) => (typeof v === 'string' && PREVIEW_FAIL_KINDS.includes(v) ? v : undefined),
    fail_cause: oneOf(FAIL_CAUSES), // why the worker said a build or change failed (lib/autoRetry.js FAIL_CAUSES)
    attempt: intIn(1, 9), // which worker try this was (1 = the first)
    account_action: (v) => (typeof v === 'string' && ACCOUNT_ACTIONS.includes(v) ? v : undefined),
    // best_default_used / question_auto_answered (lib/askFlow.js BEST_DEFAULT_ENABLED): whether the builder said what it assumed, and
    // only the length of that sentence (the sentence itself is shown to the person in the notes, never stored here)
    assumed: bool,
    assumption_chars: intIn(1, 1000),
    best_default: bool,
    // tweak_timing: where the time of one change went, in ms, from the stages the build server streams (routes/projects.routes.js)
    ms_dispatch: intIn(0, DAY_MS), // the API until the build server took the change
    ms_prepare: intIn(0, DAY_MS), // the build server's clone and set-up until the model starts
    ms_generating: intIn(0, DAY_MS),
    ms_checking: intIn(0, DAY_MS),
    ms_repairing: intIn(0, DAY_MS),
    ms_saving: intIn(0, DAY_MS), // commit, push and packing on the build server
    ms_after: intIn(0, DAY_MS), // the API after the build server's result: saving the app, updating its live address, next steps
    repaired: bool,
    // tweak_timing, from the worker's speed summary (lib/changeSpeed.js speedProps): model calls, tokens, model time, repairs
    calls: intIn(0, 50),
    failed_calls: intIn(0, 50),
    ms_model: intIn(0, DAY_MS),
    ms_last_call: intIn(0, DAY_MS),
    prompt_tokens: intIn(0, 5_000_000),
    completion_tokens: intIn(0, 1_000_000),
    reasoning_tokens: intIn(0, 1_000_000),
    cached_tokens: intIn(0, 5_000_000),
    fixes: intIn(0, 20),
    edit_mode: oneOf(['applied', 'patched', 'fallback', 'whole']),
    effort: oneOf(['low', 'medium']),
    edit_repairs: bool,
    edit_why: oneOf(['not_found', 'ambiguous', 'unreadable', 'no_file', 'too_many', 'too_big', 'other']),
    missed_edits: intIn(0, 20),
    // sha256 of a random id made on the phone (Android RatingKit SessionTrail, header x-install-hash), never an account or device id.
    // On app_open only (lib/activity.js): it joins an install's "Enjoying VibeBuild?" answer (kreativekoala.llc app_feedback.install_hash)
    // to this person's own build/change/publish/export/quick_edit events (owner request 2026-12-29).
    install_hash: (v) => (typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) ? v : undefined),
    stall_watch: bool, // the change's calls were streamed and watched for stalls (CHANGE_STALL_WATCH)
    stalls: intIn(0, 20), // calls dropped for sending nothing too long
    ms_first_byte: intIn(0, DAY_MS), // the first call's wait for its first data (streamed calls only)
});
export const PROP_KEYS = Object.freeze(Object.keys(PROP_VALIDATORS));

const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const cleanId = (v) => (typeof v === 'string' && ID.test(v) ? v : null);

/** The size bucket for a prompt's length. Only the bucket is ever stored. */
export function promptLengthBucket(length) {
    if (!Number.isFinite(length) || length < 0) return undefined;
    if (length < 40) return 'lt40';
    if (length < 100) return '40_99';
    if (length < 250) return '100_249';
    if (length < 800) return '250_799';
    return '800plus';
}

/** Which client made the request: web, android, ios or api (anything else). */
export function sourceFromRequest(req) {
    const header = String(req?.headers?.['x-client-platform'] ?? '').trim().toLowerCase();
    if (header === 'web' || header === 'android' || header === 'ios') return header;
    const ua = String(req?.headers?.['user-agent'] ?? '');
    if (/okhttp|dalvik/i.test(ua)) return 'android';
    if (/cfnetwork|darwin/i.test(ua)) return 'ios';
    if (/^mozilla\//i.test(ua)) return 'web';
    return 'api';
}

const CHAT_CHANNELS = new Set(['telegram', 'sms', 'whatsapp', 'slack', 'gchat']);
/**
 * Where a NEW build came from, for projects.source_channel and the build events: a chat channel named in the body (the bots set
 * it; analytics only, never used for any decision), else the app's own `x-platform` header (android/ios/web), else sourceFromRequest.
 */
export function channelFromRequest(req) {
    const body = typeof req?.body?.source === 'string' ? req.body.source.trim().toLowerCase() : '';
    if (CHAT_CHANNELS.has(body)) return body;
    const header = String(req?.headers?.['x-platform'] ?? '').trim().toLowerCase();
    if (header === 'web' || header === 'android' || header === 'ios') return header;
    return sourceFromRequest(req);
}

/** Copies only allow-listed keys whose values pass their validator. Never throws. */
export function cleanProps(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const key of PROP_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
        const v = PROP_VALIDATORS[key](raw[key]);
        if (v !== undefined) out[key] = v;
    }
    return out;
}

/** The row to insert, or null when the event is not allow-listed. user_id/anon_id that do not look like ids become null. */
export function buildRow({ event, userId, anonId, props }) {
    if (typeof event !== 'string' || !EVENT_SET.has(event)) return null;
    return { user_id: cleanId(userId), anon_id: cleanId(anonId), event, props: cleanProps(props) };
}

const MISSING_TABLE = (error) => error && (error.code === '42P01' || error.code === 'PGRST205' || /app_events.*(does not exist|schema cache)|could not find the table/i.test(String(error.message || '')));

/**
 * @param {{ getClient: () => any, timeoutMs?: number, maxInFlight?: number, backoffMs?: number, enabled?: () => boolean, log?: Console }} deps
 */
export function createAppEvents({ getClient, timeoutMs = 2000, maxInFlight = 50, backoffMs = 60_000, enabled = () => true, log = console, enrich = null, enrichTimeoutMs = 800 } = {}) {
    let inFlight = 0;
    const enrichTail = new Map(); // userId -> the person's latest pending lookup (see record)
    let backoffUntil = 0;
    let warnedMissing = false;
    let warnedError = false;

    /**
     * Awaitable version, used where the outcome matters (the first-build survey). Never throws.
     * @returns {Promise<{ok: boolean, reason?: 'invalid'|'disabled'|'backoff'|'duplicate'|'timeout'|'error'}>}
     */
    async function record(event, { userId, anonId, props } = {}) {
        let timer;
        try {
            const row = buildRow({ event, userId, anonId, props });
            if (!row) return { ok: false, reason: 'invalid' };
            if (!enabled()) return { ok: false, reason: 'disabled' };
            if (Date.now() < backoffUntil) return { ok: false, reason: 'backoff' };
            const client = getClient();
            if (!client) return { ok: false, reason: 'disabled' };

            // What is known about the person (internal flag, locale, country) rides on every event of theirs; props the caller
            // passed explicitly win. Best effort and time-boxed: an event is never lost, and never delayed past enrichTimeoutMs for it.
            // One person's events look this up in the order they were emitted, so a slow first lookup cannot let a later event of the
            // same person (a build_failed right after its build_started) reach the table first.
            if (enrich && row.user_id) {
                const uid = row.user_id;
                const prev = enrichTail.get(uid) || Promise.resolve();
                const mine = prev.then(async () => {
                    let t;
                    try {
                        return await Promise.race([Promise.resolve(enrich(uid)), new Promise((resolve) => { t = setTimeout(resolve, enrichTimeoutMs, null); t.unref?.(); })]);
                    } catch { return null; } finally { clearTimeout(t); }
                });
                enrichTail.set(uid, mine);
                mine.then(() => { if (enrichTail.get(uid) === mine) enrichTail.delete(uid); });
                try {
                    const extra = await mine;
                    if (extra) row.props = { ...cleanProps(extra), ...row.props };
                } catch { /* an event does not need its enrichment */ }
            }

            const ctl = new AbortController();
            timer = setTimeout(() => ctl.abort(), timeoutMs);
            timer.unref?.();
            let q = client.from('app_events').insert(row);
            if (typeof q?.abortSignal === 'function') q = q.abortSignal(ctl.signal);
            const timedOut = new Promise((resolve) => ctl.signal.addEventListener('abort', () => resolve({ error: { code: 'TIMEOUT' } })));
            const { error } = (await Promise.race([Promise.resolve(q), timedOut])) || {};
            if (!error) return { ok: true };
            if (error.code === 'TIMEOUT') return { ok: false, reason: 'timeout' };
            if (error.code === '23505') return { ok: false, reason: 'duplicate' };
            if (MISSING_TABLE(error)) {
                backoffUntil = Date.now() + backoffMs;
                if (!warnedMissing) { warnedMissing = true; log.warn('[app-events] app_events table is not available (migration not applied?); events are skipped'); }
                return { ok: false, reason: 'error' };
            }
            if (!warnedError) { warnedError = true; log.warn(`[app-events] insert failed code=${error.code || 'none'}`); }
            return { ok: false, reason: 'error' };
        } catch (e) {
            if (!warnedError) { warnedError = true; log.warn(`[app-events] insert failed: ${e?.name || 'error'}`); }
            return { ok: false, reason: 'error' };
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /** Fire and forget: returns immediately, never throws, never waits for the database. */
    function emit(event, opts) {
        try {
            if (inFlight >= maxInFlight) return;
            if (!EVENT_SET.has(event) || !enabled()) return;
            inFlight++;
            record(event, opts).catch(() => {}).finally(() => { inFlight--; });
        } catch { /* an event must never break the request that produced it */ }
    }

    /** Deletes every event of one user (account deletion). Best effort and never throws; true when the delete ran without error. */
    async function deleteForUser(userId) {
        try {
            const id = cleanId(userId);
            const client = getClient();
            if (!id || !client || !enabled()) return false;
            const { error } = await client.from('app_events').delete().eq('user_id', id);
            if (error && !MISSING_TABLE(error)) log.warn(`[app-events] could not delete a user's events code=${error.code || 'none'}`);
            return !error || !!MISSING_TABLE(error);
        } catch { return false; }
    }

    return { emit, record, deleteForUser, _state: () => ({ inFlight, backoffUntil }), _resetForTests: () => { backoffUntil = 0; warnedMissing = false; warnedError = false; } };
}
