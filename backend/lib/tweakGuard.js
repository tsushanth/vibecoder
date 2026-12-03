// One change per request. A change keeps building when the phone's connection drops, so the person who saw an error sends
// the same words again: without this the change is applied twice and uses a second one of their changes.
//
// For the same project and the same words:
//   - while the first is still building, the second waits for it and gets its result;
//   - if the first finished but its connection had already closed, the second gets that result (for REPLAY_MS).
// Neither is charged or sent to the builder. A change whose result was delivered can be repeated at once, as before, and a
// failed one can be retried. Once the project is changed some other way (another change succeeds, or a version is
// restored) an earlier result no longer describes it and is not handed out. Held in memory: one API machine; a restart
// forgets, which is the old behaviour.
import { createHash } from 'node:crypto';

export const REPLAY_MS = 10 * 60_000;
const MAX_ENTRIES = 200; // each finished, undelivered entry holds a bundle

export function createTweakGuard({ now = () => Date.now(), replayMs = REPLAY_MS, maxEntries = MAX_ENTRIES } = {}) {
    const runs = new Map(); // project + hash of the words -> { done: Promise<result|null>, result, finishedAt }
    const keyOf = (projectId, words) => `${projectId}:${createHash('sha256').update(String(words).trim()).digest('hex')}`;
    const prune = () => {
        for (const [k, r] of runs) if (r.finishedAt && now() - r.finishedAt >= replayMs) runs.delete(k);
        for (const [k, r] of runs) { if (runs.size <= maxEntries) break; if (r.finishedAt) runs.delete(k); }
    };

    /** The project changed: results kept for it are dropped, and ones still building will not be kept. */
    function changed(projectId, except) {
        for (const [k, r] of runs) {
            if (r === except || !k.startsWith(`${projectId}:`)) continue;
            if (r.finishedAt) runs.delete(k); else r.stale = true;
        }
    }

    /**
     * { earlier: Promise<result|null> } when these words are already building or have an undelivered result (null: it failed).
     * Otherwise { run }: call run.finish(result, delivered) on success, and run.close() on every way out.
     */
    function claim(projectId, words) {
        prune();
        const key = keyOf(projectId, words);
        const found = runs.get(key);
        if (found) return { earlier: found.done };
        let resolve;
        const entry = { done: new Promise((r) => { resolve = r; }), finishedAt: 0, stale: false };
        runs.set(key, entry);
        let settled = false;
        const drop = () => { if (runs.get(key) === entry) runs.delete(key); };
        return {
            run: {
                finish(result, delivered) {
                    if (settled) return;
                    settled = true;
                    resolve(result);
                    changed(projectId, entry);
                    if (delivered || entry.stale) drop();
                    else { entry.done = Promise.resolve(result); entry.finishedAt = now(); }
                },
                close() { // no result: refused, failed or crashed
                    if (settled) return;
                    settled = true;
                    resolve(null);
                    drop();
                },
            },
        };
    }

    /** The stored result reached the person: the same words are a new change again. */
    const delivered = (projectId, words) => { runs.delete(keyOf(projectId, words)); };

    return { claim, delivered, changed, size: () => runs.size };
}
