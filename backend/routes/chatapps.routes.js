// Slack (/api/slack) and Google Chat (/api/gchat) apps, each behind its own switch. Both default to OFF.
//
//   SLACK_ENABLED=true  + SLACK_SIGNING_SECRET + SLACK_BOT_TOKEN                     -> the Slack app answers
//   GCHAT_ENABLED=true  + GCHAT_PROJECT_NUMBER + GCHAT_SERVICE_ACCOUNT_JSON          -> the Google Chat app answers
//
// Off: every request gets 503 {error:'disabled'}. On but a secret missing or malformed: 503 {error:'not configured'} (fails closed,
// nothing is verified with an empty secret). Setup: docs/SLACK_GCHAT.md.
import express from 'express';
import { supabase as defaultSupabase } from '../config/database.js';
import { channelEvents } from '../lib/channelEventsInstance.js';
import { createLoopbackBuilds } from '../lib/telegram/pipeline.js';

const answer503 = (error) => { const r = express.Router(); r.use((req, res) => res.status(503).json({ error })); return r; };
const WEB = (env) => env.WEB_APP_URL || 'https://vibebuild.cc';

function coreDeps(env, { db = defaultSupabase, link = null, builds, events = channelEvents, config } = {}) {
    return { db, link, builds: builds || createLoopbackBuilds(), events, config: { webBase: WEB(env), ...config } };
}

function resumeSoon(env, core) {
    if (env.NODE_ENV === 'test') return;
    setTimeout(() => { core.resumeActive().catch(() => {}); }, 8000).unref();
}

export async function selectSlackRouter(env = process.env, deps = {}) {
    if (env.SLACK_ENABLED !== 'true') return answer503('disabled');
    const signingSecret = String(env.SLACK_SIGNING_SECRET || '');
    const botToken = String(env.SLACK_BOT_TOKEN || '');
    if (signingSecret.length < 16 || !/^xoxb-/.test(botToken)) return answer503('not configured');
    const { createSlackIntegration } = await import('../lib/chatapps/slack.js');
    const s = createSlackIntegration({ signingSecret, botToken, deps: coreDeps(env, deps), clientOptions: deps.clientOptions });
    resumeSoon(env, s.core);
    s.router.integration = s;
    return s.router;
}

/** The service account key JSON as pasted (or base64 of it). Null when it is not a usable key. */
export function parseServiceAccount(raw) {
    let text = String(raw || '').trim();
    if (!text) return null;
    if (!text.startsWith('{')) { try { text = Buffer.from(text, 'base64').toString('utf8'); } catch { return null; } }
    try {
        const j = JSON.parse(text);
        return typeof j.client_email === 'string' && typeof j.private_key === 'string' && j.private_key.includes('PRIVATE KEY') ? j : null;
    } catch { return null; }
}

export async function selectGchatRouter(env = process.env, deps = {}) {
    if (env.GCHAT_ENABLED !== 'true') return answer503('disabled');
    const projectNumber = String(env.GCHAT_PROJECT_NUMBER || '').trim();
    const credentials = parseServiceAccount(env.GCHAT_SERVICE_ACCOUNT_JSON);
    if (!/^\d{6,20}$/.test(projectNumber) || (!credentials && !deps.api)) return answer503('not configured');
    const { createGchatIntegration, createChatVerifier, createChatApi } = await import('../lib/chatapps/gchat.js');
    const g = createGchatIntegration({
        verify: deps.verify || createChatVerifier({ projectNumber, ...(deps.getCerts && { getCerts: deps.getCerts }) }),
        api: deps.api || createChatApi({ credentials }),
        deps: coreDeps(env, deps),
    });
    resumeSoon(env, g.core);
    g.router.integration = g;
    return g.router;
}
