// Reads and validates the proxy's environment. Fails fast with the NAME of the bad setting, never its value.
import { loadNotifyConfig } from '../notify/config.js';
import { loadVerifyConfig } from '../verify/config.js';
import { VISION_DAILY_MICROS, VISION_MAX_DAILY_MICROS } from '../vibe-proxy/vision.js';
const need = (env, name) => {
    const v = env[name];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`missing required setting ${name}`);
    return v.trim();
};

function pcts(env, name, def) {
    const raw = env[name];
    if (raw === undefined || raw === '') return def;
    const list = String(raw).split(',').map((x) => Number(x.trim()));
    if (!list.length || list.some((n) => !Number.isInteger(n) || n < 1 || n > 100)) throw new Error(`invalid setting ${name}: expected comma-separated whole percentages 1-100`);
    return [...new Set(list)].sort((a, b) => a - b);
}

function int(env, name, def, { min, max }) {
    const raw = env[name];
    if (raw === undefined || raw === '') return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`invalid setting ${name}: expected an integer from ${min} to ${max}`);
    return n;
}

export function loadConfig(env = process.env) {
    const databaseUrl = need(env, 'DATABASE_URL');
    const masterKey = need(env, 'VIBE_MASTER_KEY');
    const openRouterKey = need(env, 'OPENROUTER_API_KEY');
    const baseDomain = need(env, 'BASE_DOMAIN').toLowerCase();
    // vibe.ai.see uses OPENROUTER_VISION_API_KEY when it is set, otherwise the shared OPENROUTER_API_KEY (owner decision 2026-12-23). The shared
    // key has no per-key limit and auto-recharges, so vision spend is capped in code (vibe-proxy/vision.js: $1/day hard cap, per-call,
    // per-user and per-app limits) and also counts against the app, maker and platform AI caps.
    const ownVisionKey = env.OPENROUTER_VISION_API_KEY?.trim() || null;
    const visionKey = ownVisionKey || openRouterKey;
    // gpt-5.6-luna straight from OpenAI, tried after OpenRouter refuses it and before the Haiku fallback (vibe-proxy/upstream.js). Optional.
    const openAiDirectKey = env.OPENAI_DIRECT_API_KEY?.trim() || null;
    const adminToken = need(env, 'PROXY_ADMIN_TOKEN');
    if (adminToken.length < 32) throw new Error('invalid setting PROXY_ADMIN_TOKEN: expected at least 32 characters');
    if (!/^[0-9a-f]{64}$/i.test(masterKey)) throw new Error('invalid setting VIBE_MASTER_KEY: expected 64 hex characters (32 bytes)');
    const resendKey = env.RESEND_API_KEY?.trim() || null;
    const authMailFrom = env.AUTH_MAIL_FROM?.trim() || null;
    if (resendKey && !authMailFrom) throw new Error('missing required setting AUTH_MAIL_FROM (needed when RESEND_API_KEY is set)');
    const r2 = ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].map((k) => env[k]?.trim() || null);
    if (r2.some(Boolean) && !r2.every(Boolean)) throw new Error('invalid storage settings: set all of R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY or none');
    if (r2[0] && !/^[0-9a-f]{32}$/i.test(r2[0])) throw new Error('invalid setting R2_ACCOUNT_ID: expected 32 hex characters');
    if (r2[1] && !/^[a-z0-9][a-z0-9-]{2,62}$/.test(r2[1])) throw new Error('invalid setting R2_BUCKET');
    const dbPoolMax = int(env, 'DB_POOL_MAX', 5, { min: 1, max: 20 });
    // Stripe Connect: OFF unless STRIPE_CONNECT_ENABLED is exactly "true". STRIPE_SECRET_KEY here is the PLATFORM key (the same
    // Stripe account vibecoder-api uses), never a creator key; creator keys stay in the per-app vault under the same name.
    const stripeKey = env.STRIPE_SECRET_KEY?.trim() || null;
    if (stripeKey && !/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/.test(stripeKey)) throw new Error('invalid setting STRIPE_SECRET_KEY: expected a Stripe secret or restricted key');
    const connectWebhookSecret = env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim() || null;
    if (connectWebhookSecret && !/^whsec_[A-Za-z0-9_]{8,}$/.test(connectWebhookSecret)) throw new Error('invalid setting STRIPE_CONNECT_WEBHOOK_SECRET: expected whsec_...');
    // Google sign-in for end users (auth/google.js): OFF unless GOOGLE_AUTH_ENABLED is exactly "true"; then both client settings are required.
    const googleOn = env.GOOGLE_AUTH_ENABLED === 'true';
    const google = googleOn ? { clientId: need(env, 'GOOGLE_OAUTH_CLIENT_ID'), clientSecret: need(env, 'GOOGLE_OAUTH_CLIENT_SECRET') } : null;
    if (google && !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(google.clientId)) throw new Error('invalid setting GOOGLE_OAUTH_CLIENT_ID: expected <number>-<id>.apps.googleusercontent.com');
    const config = {
        port: int(env, 'PORT', 8080, { min: 1, max: 65535 }),
        dbPoolMax,
        // requests served at once before new ones get 503 + Retry-After (admission control); default scales with the pool
        maxInflight: int(env, 'MAX_INFLIGHT', dbPoolMax * 10, { min: 1, max: 100000 }),
        baseDomain,
        limits: {
            perIpPerMin: int(env, 'PER_IP_PER_MIN', 30, { min: 1, max: 100000 }),
            perAppPerMin: int(env, 'PER_APP_PER_MIN', 120, { min: 1, max: 1000000 }),
            dailyCalls: int(env, 'DAILY_CALLS', 5000, { min: 1, max: 100000000 }),
            dailySpendMicros: int(env, 'APP_AI_DAILY_MICROS', 50_000, { min: 0, max: 1_000_000_000 }),
        },
        authMailFrom,
        notify: loadNotifyConfig(env, baseDomain),
        inboxEnabled: env.INBOX_ENABLED === 'true', // the `inbox` table access level (the maker reads the rows in the VibeBuild dashboard); anything but exactly "true" is off
        makerEnabled: env.MAKER_ROLE_ENABLED === 'true', // the app maker's role (auth/maker.js): maker flag on sessions, the `maker_write` level, the maker's in-app read of inbox tables; anything but exactly "true" is off
        guestEnabled: env.GUEST_WRITE_ENABLED === 'true', // the `guest` table access level (anyone reads, anyone adds one row without sign-in); anything but exactly "true" is off
        submitEnabled: env.SUBMIT_ENABLED === 'true', // the `submit` table access level for new tables (visitors send orders, bookings, messages to the maker without sign-in; data/submit.js); anything but exactly "true" is off
        submit: { // the server-side spam guards of submit tables (data/submit.js)
            perIp: int(env, 'SUBMIT_PER_IP', 5, { min: 1, max: 1000 }),
            perIpWindowMin: int(env, 'SUBMIT_PER_IP_WINDOW_MIN', 10, { min: 1, max: 1440 }),
            perAppDay: int(env, 'SUBMIT_PER_APP_DAY', 200, { min: 1, max: 1_000_000 }),
            minMs: int(env, 'SUBMIT_MIN_MS', 2000, { min: 0, max: 60_000 }),
            dedupeSec: int(env, 'SUBMIT_DEDUPE_SEC', 60, { min: 0, max: 86_400 }),
            maxRowBytes: int(env, 'SUBMIT_MAX_ROW_BYTES', 8192, { min: 256, max: 65_536 }),
            maxText: int(env, 'SUBMIT_MAX_TEXT', 2000, { min: 80, max: 20_000 }),
        },
        authCodeEnabled: env.AUTH_CODE_ENABLED === 'true', // sign-in by emailed one-time code next to the link; anything but exactly "true" is off
        googleAuthEnabled: googleOn, // "Continue with Google" for end users (auth/google.js); client id and secret on secrets.google
        verify: loadVerifyConfig(env),                 // vibe.verify: OFF unless VERIFY_ENABLED is exactly "true"; provider keys on verify.secrets (non-enumerable)
        jobsEnabled: env.JOBS_ENABLED === 'true',   // scheduled jobs run only when this is exactly "true"; default off
        jobsTickMs: int(env, 'JOBS_TICK_MS', 30_000, { min: 1000, max: 600_000 }),
        usageFlushMs: int(env, 'USAGE_FLUSH_MS', 5000, { min: 0, max: 60_000 }), // usage events are merged in memory and written this often; 0 writes each one at once
        payStateCacheMs: Math.min(int(env, 'PAY_STATE_CACHE_MS', 30_000, { min: 0, max: Number.MAX_SAFE_INTEGER }), 30_000), // how long vibe.pay confirm may reuse Stripe's answer for one session; never more than 30 s, so a refund shows within that long
        stripeConnect: {
            enabled: env.STRIPE_CONNECT_ENABLED === 'true' && !!stripeKey,
            feeBps: int(env, 'STRIPE_CONNECT_FEE_BPS', 0, { min: 0, max: 3000 }), // platform fee in basis points of each Connect sale; 0 = none
        },
        // vibe.ai.see (vibe-proxy/vision.js): OFF unless AI_VISION_ENABLED is exactly "true".
        vision: {
            enabled: env.AI_VISION_ENABLED === 'true',
            // comma-separated app ids; when set, only these apps get photo questions (internal accounts first, owner 2026-12-29)
            onlyApps: (env.AI_VISION_ONLY_APPS || '').split(',').map((x) => x.trim()).filter(Boolean),
            keySource: ownVisionKey ? 'OPENROUTER_VISION_API_KEY' : 'OPENROUTER_API_KEY', // the setting name only, never the value
            dailyMicros: int(env, 'AI_VISION_DAILY_MICROS', VISION_DAILY_MICROS, { min: 0, max: VISION_MAX_DAILY_MICROS }), // hard cap across all apps: $2/day default, $5 most
            perUserPerDay: int(env, 'AI_VISION_PER_USER_DAY', 30, { min: 1, max: 1000 }),
            perAppPerDay: int(env, 'AI_VISION_PER_APP_DAY', 200, { min: 1, max: 100_000 }),
        },
        platformAiDailyMicros: int(env, 'PLATFORM_AI_DAILY_MICROS', 10_000_000, { min: 0, max: 1_000_000_000 }), // the backstop across every app: $10 a day
        // logged and reported (proxy-app/report.js) once a day each, as percentages of the backstop
        platformAiAlertPcts: pcts(env, 'PLATFORM_AI_ALERT_PCTS', [50, 80]),
        // Per-maker AI budget, summed across all their apps (vibe-proxy/makerBudget.js). On unless MAKER_AI_CAP_ENABLED is exactly "false".
        // Pro is 5x and Team 20x the free budget, like the other tier caps (backend/lib/tierLimits.js); each value can be set on its own.
        makerAi: {
            enabled: env.MAKER_AI_CAP_ENABLED !== 'false',
            dailyMicros: {
                free: int(env, 'MAKER_AI_DAILY_MICROS', 250_000, { min: 0, max: 1_000_000_000 }),
                pro: int(env, 'MAKER_AI_DAILY_MICROS_PRO', 1_250_000, { min: 0, max: 1_000_000_000 }),
                team: int(env, 'MAKER_AI_DAILY_MICROS_TEAM', 5_000_000, { min: 0, max: 1_000_000_000 }),
            },
            warnPct: int(env, 'MAKER_AI_WARN_PCT', 80, { min: 1, max: 100 }), // the maker is told once a UTC day when they pass this
        },
    };
    // non-enumerable so JSON.stringify and console.log of the config never print secrets
    Object.defineProperty(config, 'secrets', { value: { databaseUrl, masterKey, openRouterKey, visionKey, openAiDirectKey, adminToken, resendKey, stripeKey, connectWebhookSecret, google, r2: r2.every(Boolean) ? { accountId: r2[0], bucket: r2[1], accessKeyId: r2[2], secretAccessKey: r2[3] } : null }, enumerable: false });
    return config;
}
