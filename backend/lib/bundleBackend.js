// Does a finished app sign people in or keep records on the platform? Only this yes or no is read out of the bundle (for the
// build_ready event): no names, no content. The bundle is untrusted, so the capped zip reader is used and anything unreadable is
// "unknown" (undefined), which stores nothing.
import { readTextFiles } from './bundleZip.js';

const wanted = (name) => name === 'vibe.schema.json' || (/\.(html?|js|mjs)$/i.test(name) && name.split('/').pop() !== 'vibe.js');

export function bundleUsesBackend(bundle) {
    const r = readTextFiles(bundle, wanted);
    if (r.status !== 'ok') return undefined;
    return r.files.some((f) => f.name === 'vibe.schema.json' || /\bvibe\.(?:auth|db)\b/.test(f.text));
}
