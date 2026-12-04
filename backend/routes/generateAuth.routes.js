// GET /api/generate-auth/stats - counters from lib/generateAuth.js, worker secret required (same pattern as /api/telegram/stats).
import express from 'express';
import { WORKER_SECRET } from '../config/constants.js';
import { generateAuthStats, generateAuthMode } from '../lib/generateAuth.js';
import { costGuard as defaultCostGuard } from '../lib/costGuard.js';
import { isWorkerKey } from '../lib/workerKey.js';


export function createGenerateAuthRouter({ workerSecret = WORKER_SECRET, stats = generateAuthStats, env = process.env, costGuard = defaultCostGuard } = {}) {
    const router = express.Router();
    router.get('/stats', async (req, res) => {
        if (!isWorkerKey(req.headers['x-worker-secret'], workerSecret, env.WORKER_SECRET_PREVIOUS)) return res.status(401).json({ error: 'Unauthorized' });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, mode: generateAuthMode(env), scope: 'this machine, since its last restart', ...stats.snapshot(), costGuard: await costGuard.snapshot() });
    });
    return router;
}

export default createGenerateAuthRouter();
