// Runs prepareImport in a worker thread with a wall-clock limit. The checks are written to run in linear time, but the input is a
// stranger's file: if a future pattern ever misbehaves, the thread is stopped and the request is refused, and the API keeps serving.
import { Worker } from 'node:worker_threads';

const DEFAULT_FILE = new URL('./importWorker.js', import.meta.url);
let running = 0;

/**
 * @param {{zip?:Buffer, html?:string, title?:string}} input
 * @param {{timeoutMs?:number, maxConcurrent?:number, workerFile?:URL}} [o]
 * @returns {Promise<object>} the prepareImport result, or { ok:false, status, code, message }
 */
export function runPrepareImport(input, { timeoutMs = 3000, maxConcurrent = 2, workerFile = DEFAULT_FILE } = {}) {
    if (running >= maxConcurrent) return Promise.resolve({ ok: false, status: 503, code: 'busy', message: 'Import is busy right now. Try again in a minute.' });
    running += 1;
    return new Promise((resolve) => {
        let done = false;
        const worker = new Worker(workerFile, { workerData: input, resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 } });
        const finish = (r) => { if (done) return; done = true; clearTimeout(timer); running -= 1; worker.terminate().catch(() => {}); resolve(r); };
        const timer = setTimeout(() => finish({ ok: false, status: 422, code: 'too_slow', message: 'The file took too long to check and was refused.' }), timeoutMs);
        worker.once('message', (r) => finish(r && r.bundle ? { ...r, bundle: Buffer.from(r.bundle) } : r));
        worker.once('error', () => finish({ ok: false, status: 422, code: 'invalid_zip', message: 'The file could not be read.' }));
        worker.once('exit', (code) => finish({ ok: false, status: 500, code: 'import_failed', message: `The check stopped unexpectedly (${code}).` }));
    });
}
export const _running = () => running;
