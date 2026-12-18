// Android export delivery: the built APK is stored privately for a short time and handed back as a short-lived download link, so the
// Android app can open it in the browser (the system download and install flow) instead of writing the file and calling the installer
// itself, which needs a permission Play only allows for installer apps.
//
//   - Stored in the existing PRIVATE `deployments` bucket under `_apk-exports/`. A site folder there is always a subdomain label, which can
//     never start with `_`, so nothing here can collide with, or be served as, a site.
//   - The object name is random and the link is a storage-signed URL with a short life; nothing lists or serves the folder.
//   - Objects are swept once they pass STORED_FOR_MS (on every export, and on a timer while the link delivery is on).
//   - Only the file name shown to the person is derived from the app title, reduced to letters, digits and underscores.

import { randomBytes } from 'node:crypto';

export const EXPORT_BUCKET = 'deployments';
export const EXPORT_PREFIX = '_apk-exports';
export const LINK_LIFE_SECONDS = 600;            // how long the download link works
export const STORED_FOR_MS = 60 * 60 * 1000;     // how long the file is kept
export const MAX_APK_BYTES = 40 * 1024 * 1024;   // refuse to store anything larger (a template export is a few MB)
export const APK_MIME = 'application/vnd.android.package-archive';

/** True when this server should hand Android clients a link. Off unless APK_EXPORT_LINK is exactly "true". */
export const linkDeliveryEnabled = (env = process.env) => env.APK_EXPORT_LINK === 'true';

/** True when a request asked for the link form (new Android releases send delivery: "link"). */
export const wantsLink = (req) => req?.body?.delivery === 'link';

/** The download name: Latin letters, digits and underscores only, so a title in any script still gives a usable ".apk". */
export function exportFileName(title) {
    const base = String(title ?? '').replace(/[^a-zA-Z0-9 ]/g, '').trim().replace(/\s+/g, '_').slice(0, 40);
    return `${base || 'app'}.apk`;
}

const bucketOf = (storage) => storage.from(EXPORT_BUCKET);

/** Stores the APK bytes under a random name. Returns { path } or { error } (a short machine code, never a message). */
export async function storeApk(storage, buffer, { random = () => randomBytes(18).toString('hex') } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_APK_BYTES) return { error: 'SAVE_FAILED' };
    const path = `${EXPORT_PREFIX}/${random()}.apk`;
    try {
        const { error } = await bucketOf(storage).upload(path, buffer, { contentType: APK_MIME, upsert: false, cacheControl: '0' });
        return error ? { error: 'SAVE_FAILED' } : { path };
    } catch {
        return { error: 'SAVE_FAILED' };
    }
}

/** A signed link that downloads the stored file under `fileName`. Returns { url, expiresAt } or { error }. */
export async function downloadLink(storage, path, fileName, { now = Date.now, seconds = LINK_LIFE_SECONDS } = {}) {
    try {
        const { data, error } = await bucketOf(storage).createSignedUrl(path, seconds, { download: fileName });
        if (error || !data?.signedUrl) return { error: 'SAVE_FAILED' };
        return { url: data.signedUrl, expiresAt: new Date(now() + seconds * 1000).toISOString() };
    } catch {
        return { error: 'SAVE_FAILED' };
    }
}

/** Removes stored exports older than `olderThanMs`. Never throws; returns how many it asked storage to remove. */
export async function sweepExports(storage, { now = Date.now, olderThanMs = STORED_FOR_MS, log = console.warn } = {}) {
    try {
        const { data, error } = await bucketOf(storage).list(EXPORT_PREFIX, { limit: 100, sortBy: { column: 'created_at', order: 'asc' } });
        if (error || !Array.isArray(data)) return 0;
        const old = data
            .filter((o) => o?.name && Number.isFinite(Date.parse(o.created_at)) && now() - Date.parse(o.created_at) > olderThanMs)
            .map((o) => `${EXPORT_PREFIX}/${o.name}`);
        if (!old.length) return 0;
        const { error: rmErr } = await bucketOf(storage).remove(old);
        if (rmErr) { log('[export-apk] sweep: remove failed'); return 0; }
        return old.length;
    } catch {
        return 0;
    }
}

/** Starts the periodic sweep (every 15 minutes, never keeps the process alive). Returns a stop function. */
export function startExportSweep(getStorage, { everyMs = 15 * 60 * 1000, ...opts } = {}) {
    const t = setInterval(() => { void sweepExports(getStorage(), opts); }, everyMs);
    t.unref?.();
    return () => clearInterval(t);
}
