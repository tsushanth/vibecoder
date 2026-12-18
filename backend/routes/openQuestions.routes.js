import express from 'express';
import rateLimit from 'express-rate-limit';
import { rateLimitKey } from '../lib/clientIp.js';
import { supabase as defaultSupabase } from '../config/database.js';
import { verifiedUserId } from '../lib/verifiedUser.js';
import { isInternalRequest } from '../lib/generateAuth.js';
import { appEvents as defaultEvents } from '../lib/appEventsInstance.js';
import { openQuestionsEnabled, readOpenQuestions, writeOpenQuestions, publicQuestions, planAnswer, withItem, BY_ID } from '../lib/openQuestions/index.js';

// Questions that don't stop the build (lib/openQuestions). Creator only, with their own sign-in (or, for the Telegram bot on this
// server, the internal signature for the userId it names: lib/internalAuth.js).
//
//   GET  /api/projects/:id/open-questions[?locale=xx]        200 { questions: [...] } (empty when there are none or the switch is off)
//   POST /api/projects/:id/open-questions/:qid/keep          the maker keeps the default: no change is made. 200 { questions }
//        409 already_answered | change_running, 404 unknown question.
//   Any other answer is a follow-up change: POST /api/projects/:id/tweak with { openAnswer: { questionId, option | text } }.
//
// Each question: { id, status: open|kept|changing|answered, question, options: [{ id, label, result, recommended }], free: hint|null,
// usingNow: the default's label, answer? }. Texts in the request's language (else ?locale, else English); non-English texts are
// machine-translated.
const PROJECT_ID = /^[A-Za-z0-9-]{8,64}$/;
const limiter = (max) => rateLimit({ keyGenerator: rateLimitKey, windowMs: 60_000, limit: max, standardHeaders: false, legacyHeaders: false, message: { error: 'rate_limited' } });

const localeOf = (req) => (typeof req.query?.locale === 'string' ? req.query.locale : String(req.get?.('accept-language') || '').split(',')[0].split(';')[0] || null);

export function createOpenQuestionsRouter({ supabase = defaultSupabase, verifyUser = verifiedUserId, internal = isInternalRequest, events = defaultEvents, env = process.env, maxPerMinute = 60 } = {}) {
    const router = express.Router({ mergeParams: true });
    router.use(limiter(maxPerMinute));
    router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

    async function owned(req, res) {
        const named = typeof req.body?.userId === 'string' ? req.body.userId : typeof req.query?.userId === 'string' ? req.query.userId : null;
        const uid = (await verifyUser(req)) || (named && internal(req, named) ? named : null);
        if (!uid) { res.status(401).json({ error: 'unauthorized' }); return null; }
        const id = req.params.id;
        if (!PROJECT_ID.test(id)) { res.status(404).json({ error: 'not_found' }); return null; }
        const { data: project, error } = await supabase.from('projects').select('id, creator_id').eq('id', id).maybeSingle();
        if (error || !project) { res.status(404).json({ error: 'not_found' }); return null; }
        if (project.creator_id !== uid) { res.status(403).json({ error: 'forbidden' }); return null; }
        return { uid, id };
    }

    router.get('/', async (req, res) => {
        const who = await owned(req, res);
        if (!who) return;
        if (!openQuestionsEnabled(env)) return res.json({ questions: [] });
        const state = await readOpenQuestions(supabase, who.id);
        res.json({ questions: publicQuestions(state, { uiLocale: localeOf(req) }) });
    });

    router.post('/:qid/keep', async (req, res) => {
        const who = await owned(req, res);
        if (!who) return;
        if (!openQuestionsEnabled(env)) return res.status(404).json({ error: 'not_found' });
        const qid = req.params.qid;
        const state = await readOpenQuestions(supabase, who.id);
        const q = BY_ID[qid];
        const plan = q ? planAnswer(state, qid, { option: q.recommended }) : { error: 'unknown_question', status: 404 };
        if (plan.error) return res.status(plan.status).json({ error: plan.error });
        const next = withItem(state, qid, { status: 'kept', answer: { option: q.recommended } });
        if (!(await writeOpenQuestions(supabase, who.id, next))) return res.status(503).json({ error: 'unavailable' });
        events.emit('open_question_answered', { userId: who.uid, props: { question_id: qid, answer_how: 'keep' } });
        res.json({ questions: publicQuestions(next, { uiLocale: localeOf(req) }) });
    });
    return router;
}
