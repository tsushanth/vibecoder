// Does a caller's key match the shared worker key? During a changeover WORKER_SECRET_PREVIOUS holds the outgoing key, so the
// two sides can be switched one at a time without turning anyone away. Unset it once every caller sends the new key.
// Keep this file identical in backend/lib and worker/lib (each deploys on its own).
import { createHash, timingSafeEqual } from 'node:crypto';

const MIN_LENGTH = 16;
const digest = (value) => createHash('sha256').update(value).digest();
const same = (sent, key) => timingSafeEqual(digest(sent), digest(key));

export function isWorkerKey(sent, current, previous = process.env.WORKER_SECRET_PREVIOUS) {
    if (typeof sent !== 'string' || !sent || typeof current !== 'string' || !current) return false;
    if (same(sent, current)) return true;
    return typeof previous === 'string' && previous.length >= MIN_LENGTH && same(sent, previous);
}
