// Honest backend, second layer. lib/capabilities.js decides from the PROMPT whether a request needs accounts or shared data. This
// module looks at what the generated app really does, so a request the prompt classifier missed (or a model that wrote a pretend
// version) is still caught, and it holds the text that tells the generator to reach for the platform first.
//
// Everything here is off unless its flag is exactly "true" (BACKEND_HONESTY_CHECKS, BACKEND_FIRST_RULES): with both off a build is
// exactly what it was before (the plan does not call into this module, the rules are not appended).
//
// The detectors are small scanners, not a JavaScript parser. They judge what they can read literally, they are tuned to prefer
// missing a case over blaming a working app, and they return stable ids (HONESTY_IDS) that a later improvement system can count.
// Problem texts never echo anything found in the app.

export const HONESTY_IDS = Object.freeze({
    LOCAL_DB: 'backend.localstorage_as_database', // records that must be shared or follow a person are kept in this browser only
    FAKE_LOGIN: 'backend.fake_login',             // a sign-in screen that checks nothing real (password compared in the page, login state kept in storage)
    MOCK_DB: 'backend.mock_data_as_database',     // a hard-coded array of people-made records stands in for a database
});

const on = (env, name) => !!env && env[name] === 'true';
/** BACKEND_HONESTY_CHECKS=true turns the static detectors (and the extra device-sync prompt terms) on. */
export const honestyChecksOn = (env) => on(env, 'BACKEND_HONESTY_CHECKS');
/** BACKEND_FIRST_RULES=true appends the "real backend first" rules (only meaningful when the vibe SDK is on). */
export const backendFirstOn = (env) => on(env, 'BACKEND_FIRST_RULES');

// ---------------------------------------------------------------------------------------------------------------------------
// Which text to read
// ---------------------------------------------------------------------------------------------------------------------------
const TEXT_FILE = /\.(html?|js|mjs)$/i;
const isSdk = (p) => p.split('/').pop() === 'vibe.js';
const appFiles = (files) => Object.entries(files || {}).filter(([p, c]) => TEXT_FILE.test(p) && !isSdk(p) && typeof c === 'string');
const USES_AUTH = /\bvibe\.auth\b/;
const USES_DB = /\bvibe\.db\b/;
const hasSchema = (files) => Object.keys(files || {}).some((p) => p.split('/').pop() === 'vibe.schema.json');
/** True when the app signs people in and keeps its data through the platform (vibe.auth, vibe.db and a schema): nothing to report. */
const realBackend = (files) => { const a = appFiles(files); return a.some(([, c]) => USES_AUTH.test(c)) && a.some(([, c]) => USES_DB.test(c)) && hasSchema(files); };

// ---------------------------------------------------------------------------------------------------------------------------
// 1. localStorage (or IndexedDB) as the database
// ---------------------------------------------------------------------------------------------------------------------------
// Keys that hold one person's preferences or a draft on one device: those are fine in storage.
const PREF_KEY = /logged|login|auth|session|token|currentuser|theme|dark|light|lang|locale|setting|pref|sound|volume|mute|onboard|seen|dismiss|consent|tutorial|intro|font|colou?r|zoom|layout|view|draft|lastvisit|first(?:visit|run)|version/i;

function storageNames(c) {
    const names = new Set(['localStorage']);
    for (const m of c.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:(?:window|globalThis|self)\s*\.\s*)?localStorage\b/g)) names.add(m[1]);
    return names;
}
function constants(c) {
    const consts = new Map();
    for (const m of c.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(["'`])([^"'`\n$]{1,80})\2/g)) consts.set(m[1], m[3]);
    return consts;
}
/** Does this file write records to browser storage (anything but a preference key)? */
function writesRecordsToDevice(files) {
    for (const [p, c] of appFiles(files)) {
        if (/\bindexedDB\s*\.\s*open\s*\(/.test(c)) return p;
        const consts = constants(c);
        for (const name of storageNames(c)) {
            const n = name.replace(/\$/g, '\\$');
            for (const m of c.matchAll(new RegExp(`\\b${n}\\s*\\.\\s*setItem\\s*\\(\\s*(?:(["'\`])([^"'\`]{0,80})\\1|([A-Za-z_$][\\w$]*))`, 'g'))) {
                const key = m[2] !== undefined ? m[2] : consts.get(m[3]) ?? '';
                if (!PREF_KEY.test(key)) return p;
            }
            for (const m of c.matchAll(new RegExp(`\\b${n}\\s*(?:\\[\\s*(?:(["'\`])([^"'\`]{0,80})\\1|[A-Za-z_$][\\w$.]*)\\s*\\]|\\.\\s*([A-Za-z_$][\\w$]*))\\s*=(?![=>])`, 'g'))) {
                if (!PREF_KEY.test(m[2] ?? m[3] ?? '')) return p;
            }
        }
    }
    return null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// 2. fake login
// ---------------------------------------------------------------------------------------------------------------------------
const PASSWORD_INPUT = /<input\b[^>]*\btype\s*=\s*["']?password\b/i;
const LOGIN_WORD = /\b(?:log[ -]?in|sign[ -]?in|sign[ -]?up|signup|register|username|iniciar sesi[oó]n|entrar|cadastr|se connecter|anmelden|登录|登入|ログイン|로그인|войти|giriş yap|masuk)\b|登录|登入|ログイン|로그인|войти/i;
const CREDENTIAL_INPUT = /<input\b[^>]*\b(?:type\s*=\s*["']?(?:email|text)|name\s*=\s*["']?(?:user|email)|id\s*=\s*["']?(?:user|email))/i;
const PASS_NAME = '[A-Za-z_$.]*(?:pass(?:word)?|pwd|senha|contrasena|passwd)[A-Za-z_$]*';
const PASS_COMPARE = new RegExp(`\\b${PASS_NAME}\\s*(?:===?|!==?)|(?:===?|!==?)\\s*${PASS_NAME}\\b`, 'i');
const PASS_LOOKUP = /\.\s*(?:find|some|filter|every|findIndex)\s*\([^;]{0,160}?(?:pass|pwd)/i;
const PASS_LITERAL = /\b(?:pass(?:word)?|pwd)\s*:\s*["'`][^"'`]{1,60}["'`]/i;
const PASS_STORED = /\bsetItem\s*\([^;]{0,160}?(?:pass|pwd)/i;
const LOGIN_STATE = /(?:local|session)Storage\s*\.\s*setItem\s*\(\s*["'`][^"'`]*(?:logged|login|auth|session|currentuser|token)|\b(?:isLoggedIn|loggedIn|isAuthenticated|currentUser)\s*=\s*(?:true|\{|\w)/i;
const PRETEND = /(?:simulat|fake|mock|dummy|demo|pretend)\w*[^\n]{0,30}(?:log[ -]?in|sign[ -]?in|auth|account)|(?:log[ -]?in|sign[ -]?in|auth)\w*[^\n]{0,30}(?:simulat|fake|mock|dummy|demo|pretend)/i;

/** Variables and elements named after a password field's id or name (`p`, `pw`, `secret`): comparing their value in the page is a password check. */
function passwordFieldNames(all) {
    const names = new Set();
    for (const m of all.matchAll(/<input\b[^>]*\btype\s*=\s*["']?password\b[^>]*>/gi)) for (const a of m[0].matchAll(/\b(?:id|name)\s*=\s*["']?([A-Za-z_$][\w$-]{0,30})/gi)) names.add(a[1]);
    return names;
}
function comparesPasswordField(all) {
    for (const n of passwordFieldNames(all)) {
        const e = n.replace(/[$-]/g, (ch) => '\\' + ch);
        if (new RegExp(`(?:\\b${e}\\b|getElementById\\(\\s*["']${e}["']\\s*\\)|querySelector\\(\\s*["']#${e}["']\\s*\\))\\s*(?:\\.\\s*value\\s*)?(?:===?|!==?)|(?:===?|!==?)\\s*(?:\\b${e}\\b|getElementById\\(\\s*["']${e}["']\\s*\\))\\s*\\.\\s*value|\\b${e}\\s*\\.\\s*value\\s*(?:===?|!==?)|(?:===?|!==?)\\s*\\b${e}\\s*\\.\\s*value`).test(all)) return true;
    }
    return false;
}

function hasFakeLogin(files) {
    const app = appFiles(files);
    const all = app.map(([, c]) => c).join('\n');
    const surface = PASSWORD_INPUT.test(all) || (LOGIN_WORD.test(all) && CREDENTIAL_INPUT.test(all));
    if (!surface) return null;
    const handled = (c) => PASS_COMPARE.test(c) || PASS_LOOKUP.test(c) || PASS_LITERAL.test(c) || PASS_STORED.test(c) || LOGIN_STATE.test(c) || PRETEND.test(c);
    const hit = app.find(([, c]) => handled(c));
    if (hit) return hit[0];
    return (LOGIN_WORD.test(all) || CREDENTIAL_INPUT.test(all)) && comparesPasswordField(all) ? app[0][0] : null; // a PIN lock (a password box with no sign-in wording or username box) is not a sign-in
}

// ---------------------------------------------------------------------------------------------------------------------------
// 3. a hard-coded array standing in for a database
// ---------------------------------------------------------------------------------------------------------------------------
// Records people make (not a catalogue the creator curates): a list of these written into the code is sample data pretending to be a database.
const RECORD_NAME = /^(?:users?|accounts?|members?|customers?|clients?|orders?|bookings?|appointments?|reservations?|messages?|comments?|posts?|reviews?|entries|scores?|leaderboard|students?|submissions?|responses?|tickets?|expenses?|contacts?|friends?|players?|rsvps?|guests?|votes?|bids?|chats?|conversations?|registrations?)$/i;
const SAMPLE_WORD = /mock|sample|dummy|fake|placeholder|demo|seed|initial|default/i;

/** The number of top-level object literals in the array literal that starts at `open` (the index of "["), or -1 when it does not close. Quotes are skipped, so brackets inside strings do not count. */
function objectCount(src, open) {
    let depth = 0, n = 0;
    for (let i = open; i < src.length; i++) {
        const ch = src[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
            continue;
        }
        if (ch === '[') depth++;
        else if (ch === '{') { if (depth === 1) n++; depth++; } else if (ch === '(') depth++;
        else if (ch === ']' || ch === '}' || ch === ')') { depth--; if (depth === 0) return n; }
    }
    return -1;
}
function hasMockDatabase(files) {
    for (const [p, c] of appFiles(files)) {
        for (const m of c.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\[/g)) {
            const name = m[1];
            const open = m.index + m[0].length - 1;
            const n = objectCount(c, open);
            if (n < 2) continue;
            const base = name.replace(/^(?:mock|sample|dummy|fake|demo|seed|initial|default)_?/i, '').replace(/(?:Data|List|Array|Db|DB)$/, '');
            const before = c.slice(Math.max(0, m.index - 100), m.index);
            if (RECORD_NAME.test(name) || RECORD_NAME.test(base)) return p;
            if (n >= 3 && (SAMPLE_WORD.test(name) || /(?:mock|sample|dummy|fake|placeholder|demo)[^\n]*\s*$/i.test(before))) return p;
        }
    }
    return null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------------------------------------
/**
 * What the app pretends to be. [] when disabled, when the app really uses the platform backend, or when nothing is found.
 * opts.requested: the request asked for accounts or data shared between people or kept across devices. The storage and mock-data
 * findings need it (a local app that keeps its own notes is fine); a fake login is reported either way, because an app that shows a
 * sign-in screen that checks nothing is misleading whatever the prompt said.
 * Returns [{ id, file }] in a fixed order (file is a path in the app, never content).
 */
export function backendFindings(files, { requested = false, enabled = false } = {}) {
    if (!enabled || !files || realBackend(files)) return [];
    const out = [];
    const login = hasFakeLogin(files);
    if (login) out.push({ id: HONESTY_IDS.FAKE_LOGIN, file: login });
    if (requested) {
        const store = writesRecordsToDevice(files);
        if (store) out.push({ id: HONESTY_IDS.LOCAL_DB, file: store });
        const mock = hasMockDatabase(files);
        if (mock) out.push({ id: HONESTY_IDS.MOCK_DB, file: mock });
    }
    return out;
}

const PROBLEM = {
    [HONESTY_IDS.LOCAL_DB]: 'the request needs data that follows a person or is shared between people, but the app keeps its records only in this browser (localStorage or IndexedDB), where nobody else and no other device can see them. Use vibe.auth and vibe.db with a vibe.schema.json table; keep localStorage for settings and drafts only',
    [HONESTY_IDS.FAKE_LOGIN]: 'the app has a sign-in screen that does not check anything real (a password compared in the page, or a logged-in flag kept in storage). Use vibe.auth (email magic link) for accounts, or remove the sign-in screen and do not pretend there are accounts',
    [HONESTY_IDS.MOCK_DB]: 'the app uses a hard-coded list of users, orders, posts or similar records as its database, so what one person adds is never seen by anyone else. Keep those records with vibe.db instead (declare the table in vibe.schema.json), or remove the sample records and say plainly that data stays on this phone',
};
// platform: false when the app cannot use the backend (the platform is off, or the request needs something it cannot protect): the only
// honest remedy for a pretend sign-in is then to remove it, and records kept on the phone are exactly what the app is allowed to do.
const DEVICE_FAKE_LOGIN = 'the app has a sign-in screen that does not check anything real (a password compared in the page, or a logged-in flag kept in storage). Accounts are not available in this app: remove the sign-in screen and every pretend account, do not use any vibe call, and keep the data in localStorage for one person on this phone';
/** The findings that can still be acted on: without the platform only a pretend sign-in can (storage and sample data are the honest fallback there). */
export const actionable = (findings, { platform = true } = {}) => (findings || []).filter((f) => platform || f.id === HONESTY_IDS.FAKE_LOGIN);
/** Fix-pass texts for findings (fixed words, nothing from the app). */
export const findingProblems = (findings, { platform = true } = {}) => actionable(findings, { platform }).map((f) => (!platform && f.id === HONESTY_IDS.FAKE_LOGIN ? DEVICE_FAKE_LOGIN : PROBLEM[f.id])).filter(Boolean);

// ---------------------------------------------------------------------------------------------------------------------------
// Generator rules
// ---------------------------------------------------------------------------------------------------------------------------
export const BACKEND_FIRST_RULES = `
## Real backend first (overrides the advice to use localStorage, here and in the request)
When the request asks for accounts or sign-in, for data that must be there on another device or after the browser is cleared, or for data that more than one person reads or writes (a board, a list for a group, a leaderboard, records one person makes for others to see), build it on vibe.auth and vibe.db as described above: load vibe.js, declare every table in vibe.schema.json, require sign-in, keep the records in the tables. For such a request this is the default, not an option, and it takes priority over "use localStorage to persist user data".
- Never fake it. No login form that compares a typed password with text in the code or with something kept in localStorage; no hard-coded list of users, orders, posts or messages standing in for a database; no timer that pretends to sign in or to sync; no demo mode that looks like the real thing.
- localStorage stays for one person's settings and drafts on one device (a theme, a language, an unfinished form). It is never the place where records that follow a person or are shared live.
- Use access "owner" for a person's own records, and "public_read" only for a board everyone may read. Never "authenticated".
- If the platform cannot do part of the request (one person reading other people's private entries, an admin screen, push notifications, email or messages to other people), build the closest version that really works, and say in one visible line inside the app, in the language of the request, what is not available. Never show a feature that does nothing.
- A request that does not need any of this (a game, a calculator, a timer, a personal list that never leaves the phone) stays local and shows no sign-in.
`;

/** Appends the real-backend-first rules when enabled (and the SDK is on: the caller passes both). Identity when disabled. */
export const withBackendFirstRules = (rules, enabled) => (enabled ? `${rules}\n${BACKEND_FIRST_RULES}` : rules);
