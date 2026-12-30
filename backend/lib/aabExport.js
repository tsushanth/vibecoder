// Google Play export (POST /api/projects/:id/export-aab, AAB_EXPORT_ENABLED; off = the routes step aside).
// Design option A: Play App Signing on, a per-app upload key the build worker makes or receives for one build and that nobody keeps.
// The same package rules as worker/lib/aab.js (the worker checks again before it builds).
// Saved package name: column projects.android_package, PROPOSED, NOT APPLIED (no existing column fits):
//   alter table public.projects add column if not exists android_package text
//     check (android_package is null or android_package ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' and length(android_package) <= 100);
// Until it exists the reads below answer "none saved" and the save is a no-op, so the creator's pick comes with each request.

export const aabExportEnabled = () => process.env.AAB_EXPORT_ENABLED === 'true';

const JAVA_RESERVED = new Set(('abstract assert boolean break byte case catch char class const continue default do double else enum extends final ' +
    'finally float for goto if implements import instanceof int interface long native new package private protected public return short static ' +
    'strictfp super switch synchronized this throw throws transient try void volatile while true false null _ var record yield sealed permits').split(' '));
const SEGMENT = /^[a-z][a-z0-9_]*$/;

export function defaultPackageName(projectId) {
    return `com.vibebuild.app.a${String(projectId || 'app').replace(/[^a-zA-Z0-9]/g, '').substring(0, 20).toLowerCase()}`;
}

/** null when `name` may be used for this project, else package_format | package_reserved | package_example. */
export function packageNameProblem(name, projectId) {
    if (typeof name !== 'string' || name.length === 0 || name.length > 100) return 'package_format';
    const parts = name.split('.');
    if (parts.length < 2) return 'package_format';
    for (const p of parts) if (!SEGMENT.test(p) || JAVA_RESERVED.has(p)) return 'package_format';
    if ((name === 'com.vibebuild' || name.startsWith('com.vibebuild.')) && name !== defaultPackageName(projectId)) return 'package_reserved';
    if (name === 'com.example' || name.startsWith('com.example.')) return 'package_example';
    return null;
}

export const MAX_KEY_B64 = 90_000; // a 64 KB keystore in base64, with room

/**
 * The creator's key from a request body: undefined (first export), { key } (an update), or { error: 'key_invalid' }.
 * Shape only; whether the password opens it is the worker's check. The values are passed on untouched and never logged.
 */
export function readKey(body) {
    const k = body?.key;
    if (k === undefined || k === null) return undefined;
    if (typeof k !== 'object' || Array.isArray(k)) return { error: 'key_invalid' };
    const { jks, password, alias } = k;
    if (typeof jks !== 'string' || jks.length < 40 || jks.length > MAX_KEY_B64 || !/^[A-Za-z0-9+/=\s]+$/.test(jks)) return { error: 'key_invalid' };
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) return { error: 'key_invalid' };
    const a = alias === undefined || alias === '' ? 'upload' : alias;
    if (typeof a !== 'string' || a.length > 128 || !/^[\x21-\x7e][\x20-\x7e]*$/.test(a)) return { error: 'key_invalid' };
    return { key: { jks: jks.replace(/\s+/g, ''), password, alias: a } };
}

// The English answers the client shows. Codes are what the client keys its own (translated) text on.
export const AAB_MESSAGES = Object.freeze({
    package_format: 'Use a package name like com.yourname.appname: lowercase letters, digits and underscores, at least two parts separated by dots.',
    package_reserved: 'Package names starting with com.vibebuild are reserved. Please use your own, like com.yourname.appname.',
    package_example: 'Google Play does not accept package names starting with com.example. Please use your own.',
    package_locked: 'This app already has a package name for Google Play. It cannot be changed.',
    key_invalid: 'The upload key or its password is not right. Check the .jks file, the password and the key alias.',
    no_host: 'Publish or preview the app once before downloading it for Google Play.',
    busy: 'Another Android build is running. Please try again in a minute.',
    build_failed: 'The Google Play download could not be made. Please try again.',
    no_bundle: 'Could not retrieve project bundle. Try previewing the project first.',
});

// app_events props (closed lists): first export or update, and how it ended.
export const AAB_KINDS = Object.freeze(['first', 'update']);
export const AAB_RESULTS = Object.freeze(['ok', 'key_invalid', 'package_invalid', 'package_locked', 'no_host', 'no_bundle', 'busy', 'timeout', 'failed']);

/** File name for the download: <app>-google-play.zip (letters, digits, dashes). */
export function aabFileName(title) {
    const base = String(title || '').normalize('NFKD').replace(/[^A-Za-z0-9 -]/g, '').trim().replace(/\s+/g, '-').substring(0, 40) || 'app';
    return `${base}-google-play.zip`;
}

/**
 * The package name already saved for a project (column projects.android_package), or null. Tolerates the column not existing yet
 * (the migration is proposed, not applied): any read error is "none saved", so the creator's choice is taken from the request.
 */
export async function readSavedPackage(supabase, projectId) {
    try {
        const { data, error } = await supabase.from('projects').select('android_package').eq('id', projectId).single();
        if (error || !data) return null;
        return typeof data.android_package === 'string' && data.android_package ? data.android_package : null;
    } catch { return null; }
}

/** Saves the package name once (only while none is saved). Returns true when stored; false (no throw) when the column is missing. */
export async function savePackageOnce(supabase, projectId, pkg) {
    try {
        const { error } = await supabase.from('projects').update({ android_package: pkg }).eq('id', projectId).is('android_package', null);
        return !error;
    } catch { return false; }
}
