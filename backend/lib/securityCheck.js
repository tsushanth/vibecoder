// Pre-publish security check of a generated app (report item 7, contract vb610): three plain findings computed from the project's
// stored bundle, no model call. Information for the creator, never a block on publishing.
//
//   public_admin       the app's own files show an admin / manager / owner view (headings, ids, hash routes such as #admin or /admin)
//                      and nothing in the code gates it to the maker (vibe.auth.isMaker() or `.maker` on the user from vibe.auth.user()).
//   secret_in_code     a credential-shaped value in the app's own files (the same patterns that move pasted keys into the vault,
//                      lib/vendor/capture.js, plus a quoted `apiKey: "..."` style assignment).
//   anyone_can_delete  a table in vibe.schema.json whose access level lets people other than the row's author delete rows (no level
//                      of today does; the check is kept for future levels), or an app without vibe.db that sends DELETE requests
//                      through vibe.api to a connector.
//
// Heuristics on English words and code shapes: they catch the plain cases (the WhatsApp shop's open "Shop manager") and can miss
// disguised ones. A plain "Dashboard" heading is NOT flagged on its own (personal trackers use it for the person's own data).
import { readTextFiles } from './bundleZip.js';
import { isHiddenName } from './hiddenFiles.js';
import { schemaFromBundle } from './bundleSchema.js';
import { extractSecrets } from './vendor/capture.js';

export const KINDS = Object.freeze(['public_admin', 'secret_in_code', 'anyone_can_delete']);

// Files the platform adds or the app pulls in from elsewhere: not the app's own code.
const PLATFORM_FILE = /(^|\/)(vibe\.js|vibedata\.js|vibe\.(manifest|schema|jobs)\.json|package(-lock)?\.json)$/i;
const VENDOR = /(^|\/)(vendor|node_modules|lib\/vendor)\//i;
const MINIFIED = /\.min\.(js|css)$/i;
const CODE_FILE = /\.(html?|m?js|jsx|tsx?|vue|svelte|json)$/i;

export const isOwnFile = (name) => CODE_FILE.test(name) && !isHiddenName(name) && !PLATFORM_FILE.test(name) && !VENDOR.test(name) && !MINIFIED.test(name);

// ---- public_admin
// Words that name a view for the person who runs the app, in a heading, a button/tab label or a title.
const ADMIN_WORDS = String.raw`(?:admin(?:istrator)?(?:\s+(?:panel|area|page|view|dashboard|settings))?|(?:shop|store|owner|product|order|menu|seller|site)s?\s+(?:manager|management|admin|dashboard|panel|setup|settings)|manage\s+(?:the\s+|your\s+|my\s+)?(?:products?|orders?|items?|menu|shop|store|inventory|stock|listings?|catalog(?:ue)?)|edit\s+(?:the\s+)?products?|(?:all|incoming|new|customer|recent)\s+orders|orders?(?:\s+list)?|order\s+list|settings\s+for\s+the\s+owner|owner\s+(?:only|settings|view|area|tools))`;
const HEADING = new RegExp(String.raw`<(h[1-6]|legend|summary)\b[^>]{0,300}>(?:\s|<[^<>]{1,200}>|[^<\w\s]){0,80}${ADMIN_WORDS}[^<\w]{0,12}<`, 'i');
const LABEL = new RegExp(String.raw`<(button|a|li)\b[^>]{0,300}>(?:\s|<[^<>]{1,200}>|[^<\w\s]){0,80}${ADMIN_WORDS}[^<\w]{0,12}<`, 'i');
// ids, classes and data attributes: id="admin", id="adminPanel", class="shop-manager", data-view="manage-products"
const ATTR = /\b(?:id|data-(?:view|page|tab|screen|route|section))\s*=\s*["'][\w-]{0,40}(?:admin|manager|manage[-_]?(?:products?|orders?|items?|shop|store))[\w-]{0,40}["']/i;
// hash routes and paths: "#admin", '#/admin', "/admin", "#manage", "#dashboard" used as a route
const ROUTE = /["'`](?:#\/?|\/)(?:admin|manage(?:r|ment)?|owner|dashboard\/admin|shop-?manager)(?:[/?#"'`]|\b)/i;

/** True when one of the app's files shows an admin-like view. */
export function adminViewIn(text) {
    const s = String(text || '');
    return HEADING.test(s) || LABEL.test(s) || ATTR.test(s) || ROUTE.test(s);
}

const IS_MAKER_CALL = /\bvibe\s*\.\s*auth\s*\.\s*isMaker\s*\(/;
const USER_CALL = /\bvibe\s*\.\s*auth\s*\.\s*user\s*\(/;
const MAKER_READ = /(?:\.\s*maker\b(?!\s*=[^=])|\[\s*["']maker["']\s*\]|\{[^{}]{0,200}\bmaker\b[^{}]{0,200}\}\s*=)/;

/** A maker gate anywhere in the app's own code. */
export function hasMakerGate(allText) {
    const s = String(allText || '');
    return IS_MAKER_CALL.test(s) || (USER_CALL.test(s) && MAKER_READ.test(s));
}

// ---- secret_in_code
const QUOTED_SECRET = /\b(?:api[_-]?key|apikey|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|private[_-]?key|password|client[_-]?secret)["']?\s*[:=]\s*["'`]([A-Za-z0-9_\-+/=.]{20,})["'`]/i;

/** True when the text holds a credential-shaped value. */
export function secretIn(text) {
    const s = String(text || '');
    if (extractSecrets(s).found.some((f) => f.kind !== 'generic')) return true;
    const m = QUOTED_SECRET.exec(s);
    return !!m && /\d/.test(m[1]) && /[A-Za-z]/.test(m[1]) && !/^(?:x{6,}|your|placeholder|example)/i.test(m[1]);
}

// ---- anyone_can_delete
// Levels where only the row's author (or the maker) deletes: owner, public_read, authenticated, private, inbox, guest, maker_write, submit.
// Levels that let anyone else delete. None exist today; listed so a future level of that kind is reported the day it is added.
export const ANYONE_DELETES = Object.freeze(new Set(['public_write', 'anyone_write', 'shared_write', 'open']));
const DB_CALL = /\bvibe\s*\.\s*db\b/;
const API_DELETE = /\bvibe\s*\.\s*api\s*\([\s\S]{0,400}?\bmethod\s*:\s*["'`]delete["'`]/i;

export function tablesAnyoneCanDelete(spec) {
    const tables = spec && typeof spec === 'object' && spec.tables && typeof spec.tables === 'object' ? spec.tables : {};
    return Object.keys(tables).filter((t) => {
        const access = tables[t] && typeof tables[t] === 'object' && typeof tables[t].access === 'string' ? tables[t].access : 'owner';
        return ANYONE_DELETES.has(access);
    });
}

/**
 * Findings for a set of the app's own files and its schema.
 * @param {{files:{name:string,text:string}[], schema?:object|null}} input
 * @returns {{kind:string, file:string|null}[]}
 */
export function findingsFor({ files, schema = null }) {
    const own = (files || []).filter((f) => f && typeof f.name === 'string' && isOwnFile(f.name));
    const ordered = [...own].sort((a, b) => (b.name === 'index.html') - (a.name === 'index.html') || a.name.localeCompare(b.name));
    const all = ordered.map((f) => f.text).join('\n');
    const findings = [];

    const adminFile = ordered.find((f) => adminViewIn(f.text));
    if (adminFile && !hasMakerGate(all)) findings.push({ kind: 'public_admin', file: adminFile.name });

    const secretFile = ordered.find((f) => secretIn(f.text));
    if (secretFile) findings.push({ kind: 'secret_in_code', file: secretFile.name });

    if (tablesAnyoneCanDelete(schema).length) findings.push({ kind: 'anyone_can_delete', file: 'vibe.schema.json' });
    else if (!DB_CALL.test(all)) {
        const delFile = ordered.find((f) => API_DELETE.test(f.text));
        if (delFile) findings.push({ kind: 'anyone_can_delete', file: delFile.name });
    }
    return findings;
}

/** Findings for a stored base64 zip bundle. null when the bundle cannot be read. */
export function checkBundle(bundle) {
    const r = readTextFiles(bundle, isOwnFile);
    if (r.status !== 'ok') return null;
    const s = schemaFromBundle(bundle);
    return findingsFor({ files: r.files, schema: s.status === 'found' ? s.spec : null });
}
