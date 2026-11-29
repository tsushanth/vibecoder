// Honest backend, second layer. lib/capabilities.js decides from the PROMPT whether a request needs accounts or shared data. This
// module looks at what the generated app really does, so a draft that wrote a pretend version is caught, and it holds the text
// that tells the generator to reach for the platform first.
//
// Everything here is off unless its flag is set (BACKEND_HONESTY_CHECKS = "true" acts, "report" only records; BACKEND_FIRST_RULES = "true"):
// with both off a build is exactly what it was before (the plan does not call into this module, the rules are not appended).
//
// The detectors are small scanners, not a JavaScript parser. They judge what they can read literally, they prefer missing a case to
// blaming a working app, and they return stable ids (HONESTY_IDS) that a later improvement system can count. Problem texts never echo
// anything found in the app. Every scan is linear in the size of the app and is skipped above MAX_SCAN_CHARS.

export const HONESTY_IDS = Object.freeze({
    LOCAL_DB: 'backend.localstorage_as_database', // records that must be shared or follow a person are kept in this browser only
    FAKE_LOGIN: 'backend.fake_login',             // a sign-in form (username/email + password) whose check is done in the page
    MOCK_DB: 'backend.mock_data_as_database',     // a hard-coded array of people-made records stands in for a database
});

/** Apps (all text files together) larger than this are not scanned: no finding. Normal generated apps are well below 100 KB. */
export const MAX_SCAN_CHARS = 250_000;

const on = (env, name) => !!env && env[name] === 'true';
/** BACKEND_HONESTY_CHECKS: 'act' ("true": findings cause a fix pass and a label), 'report' (findings are only recorded) or 'off' (anything else). */
export const honestyMode = (env) => (env && env.BACKEND_HONESTY_CHECKS === 'true' ? 'act' : env && env.BACKEND_HONESTY_CHECKS === 'report' ? 'report' : 'off');
export const honestyChecksOn = (env) => honestyMode(env) === 'act';
/** BACKEND_FIRST_RULES=true appends the "real backend first" rules (only meaningful when the vibe SDK is on). */
export const backendFirstOn = (env) => on(env, 'BACKEND_FIRST_RULES');

// ---------------------------------------------------------------------------------------------------------------------------
// Which text to read
// ---------------------------------------------------------------------------------------------------------------------------
const TEXT_FILE = /\.(html?|js|mjs)$/i;
const isSdk = (p) => p.split('/').pop() === 'vibe.js';
const rawFiles = (files) => Object.entries(files || {}).filter(([p, c]) => TEXT_FILE.test(p) && !isSdk(p) && typeof c === 'string');
const USES_AUTH = /\bvibe\.auth\b/;
const USES_DB = /\bvibe\.db\b/;
const hasSchema = (files) => Object.keys(files || {}).some((p) => p.split('/').pop() === 'vibe.schema.json');

/**
 * The text with comments removed (HTML comments, /* *\/ and // to the end of the line), one pass, linear. Quotes are tracked so a
 * "//" inside a string or a URL attribute stays. Apostrophes in plain HTML text only affect their own line.
 */
export function stripComments(src) {
    let out = '';
    const n = src.length;
    let i = 0, last = 0;
    while (i < n) {
        const ch = src[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            const q = ch;
            i++;
            while (i < n && src[i] !== q) { if (src[i] === '\\') i++; else if (q !== '`' && src[i] === '\n') break; i++; }
            i++;
        } else if (ch === '/' && src[i + 1] === '/' ) {
            out += src.slice(last, i); while (i < n && src[i] !== '\n') i++; last = i;
        } else if (ch === '/' && src[i + 1] === '*') {
            out += src.slice(last, i); const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; out += ' '; last = i;
        } else if (ch === '<' && src.startsWith('<!--', i)) {
            out += src.slice(last, i); const e = src.indexOf('-->', i + 4); i = e < 0 ? n : e + 3; out += ' '; last = i;
        } else i++;
    }
    return out + src.slice(last);
}

/** The app's text files as [path, text without comments, raw text], or [] when the whole app is too large to scan. */
function appFiles(files) {
    const raw = rawFiles(files);
    let total = 0;
    for (const [, c] of raw) total += c.length;
    if (total > MAX_SCAN_CHARS) return [];
    return raw.map(([p, c]) => [p, stripComments(c), c]);
}
/** True when the app signs people in and keeps its data through the platform (vibe.auth, vibe.db and a schema): nothing to report. */
const realBackend = (files) => { const a = rawFiles(files); return a.some(([, c]) => USES_AUTH.test(c)) && a.some(([, c]) => USES_DB.test(c)) && hasSchema(files); };

// ---------------------------------------------------------------------------------------------------------------------------
// 1. localStorage (or IndexedDB) as the database
// ---------------------------------------------------------------------------------------------------------------------------
// Words in a key that mean one person's preferences, a draft or login state on one device: those are fine in storage. Whole words only
// (camelCase and snake_case are split), so "reviews", "workout_sessions" and "author_posts" are records.
const PREF_WORDS = new Set(['theme', 'dark', 'light', 'lang', 'language', 'locale', 'setting', 'settings', 'pref', 'prefs', 'preference', 'preferences', 'sound', 'volume', 'mute', 'muted', 'onboarding', 'onboarded', 'seen', 'dismissed', 'dismiss', 'consent', 'tutorial', 'intro', 'font', 'color', 'colour', 'zoom', 'layout', 'draft', 'visit', 'lastvisit', 'version', 'login', 'auth', 'session', 'token', 'currentuser']);
const isPrefKey = (key) => /^(?:current_?user|(?:is_?)?logged_?in)$/i.test(key) || key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).some((w) => PREF_WORDS.has(w));

const MAX_ALIASES = 8;
function storageNames(c) {
    const names = new Set(['localStorage']);
    for (const m of c.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]{0,40})\s*=\s*(?:(?:window|globalThis|self)\s*\.\s*)?localStorage\b/g)) { if (names.size > MAX_ALIASES) break; names.add(m[1]); }
    return names;
}
function constants(c) {
    const consts = new Map();
    for (const m of c.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]{0,40})\s*=\s*(["'`])([^"'`\n$]{1,80})\2/g)) { if (consts.size > 200) break; consts.set(m[1], m[3]); }
    return consts;
}
/** The first file that writes records to browser storage (anything but a preference key), or null. */
function writesRecordsToDevice(app) {
    for (const [p, c] of app) {
        if (/\bindexedDB\s*\.\s*open\s*\(/.test(c)) return p;
        const consts = constants(c);
        for (const name of storageNames(c)) {
            const n = name.replace(/\$/g, '\\$');
            for (const m of c.matchAll(new RegExp(`\\b${n}\\s*\\.\\s*setItem\\s*\\(\\s*(?:(["'\`])([^"'\`]{0,80})\\1|([A-Za-z_$][\\w$]{0,40}))`, 'g'))) {
                const key = m[2] !== undefined ? m[2] : consts.get(m[3]) ?? '';
                if (!isPrefKey(key)) return p;
            }
            for (const m of c.matchAll(new RegExp(`\\b${n}\\s*(?:\\[\\s*(?:(["'\`])([^"'\`]{0,80})\\1|[A-Za-z_$][\\w$.]{0,40})\\s*\\]|\\.\\s*([A-Za-z_$][\\w$]{0,40}))\\s*=(?![=>])`, 'g'))) {
                if (!isPrefKey(m[2] ?? m[3] ?? '')) return p;
            }
        }
    }
    return null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// 2. fake login: a sign-in FORM (a username or email box and a password box) whose check is made in the page
// ---------------------------------------------------------------------------------------------------------------------------
// A local PIN or master-password lock has only a password box; a player-name box, a "register" button or a "sign up" newsletter has no password box.
const inputTags = (c) => [...c.matchAll(/<input\b[^>]{0,400}>/gi)].slice(0, 400).map((m) => m[0]);
const isPasswordInput = (t) => /\btype\s*=\s*["']?password\b/i.test(t);
const isCredentialInput = (t) => /\btype\s*=\s*["']?email\b/i.test(t) || /\b(?:id|name|placeholder|autocomplete|aria-label)\s*=\s*["'][^"']{0,40}?(?:user ?name|user\b|e-?mail|login|account|usuario|correo|utilisateur|benutzer)/i.test(t);
// a password-like name as a WHOLE word (password, pass, pwd, passcode, loginPassword, userPass), never inside other words (passed, passengers, compass)
const PW = '(?:\\b(?:pass(?:word|code)?|pwd|passwd|senha|contrasena|PASS(?:WORD)?)|[a-z0-9_$](?:Pass(?:word|code)?|Pwd|Senha))\\b';
const PASS_COMPARE = new RegExp(`${PW}\\s*(?:===?|!==?)|(?:===?|!==?)\\s*(?:[\\w$]{1,30}\\s*\\.\\s*){0,2}${PW}`);
const PASS_LOOKUP = new RegExp(`\\.\\s*(?:find|some|filter|every|findIndex)\\s*\\([^;]{0,160}?${PW}`);
const PASS_LITERAL = new RegExp(`${PW}["']?\\s*:\\s*["'\`][^"'\`]{1,60}["'\`]`);
const PASS_STORED = new RegExp(`\\bsetItem\\s*\\([^;]{0,160}?${PW}`);
// the page says out loud that the sign-in is a pretence (visible text or a string, not a comment: comments are removed)
const PRETEND = /(?:simulat\w{0,6}|fake|mock|pretend\w{0,4})\W{0,12}(?:log[ -]?in|sign[ -]?in)|(?:log[ -]?in|sign[ -]?in)\W{0,12}(?:simulat\w{0,6}|fake|mock|pretend\w{0,4})/i;
const MAX_PW_FIELDS = 5;

function comparesPasswordField(all, tags) {
    const names = new Set();
    for (const t of tags.filter(isPasswordInput)) for (const a of t.matchAll(/\b(?:id|name)\s*=\s*["']?([A-Za-z_$][\w$-]{0,30})/gi)) { if (names.size < MAX_PW_FIELDS) names.add(a[1]); }
    for (const n of names) {
        const e = n.replace(/[$-]/g, (ch) => '\\' + ch);
        if (new RegExp(`(?:\\b${e}\\b|getElementById\\(\\s*["']${e}["']\\s*\\)|querySelector\\(\\s*["']#${e}["']\\s*\\))\\s*(?:\\.\\s*value\\s*)?(?:===?|!==?)|(?:===?|!==?)\\s*(?:\\b${e}\\b|getElementById\\(\\s*["']${e}["']\\s*\\))\\s*\\.\\s*value|\\b${e}\\s*\\.\\s*value\\s*(?:===?|!==?)|(?:===?|!==?)\\s*\\b${e}\\s*\\.\\s*value`).test(all)) return true;
    }
    return false;
}

function hasFakeLogin(app) {
    if (!app.length) return null;
    if (app.some(([, c]) => USES_AUTH.test(c))) return null; // real sign-in
    const all = app.map(([, c]) => c).join('\n');
    const tags = inputTags(all);
    if (!tags.some(isPasswordInput) || !tags.some(isCredentialInput)) return null;
    const handled = (c) => PASS_COMPARE.test(c) || PASS_LOOKUP.test(c) || PASS_LITERAL.test(c) || PASS_STORED.test(c) || PRETEND.test(c);
    const hit = app.find(([, c]) => handled(c));
    if (hit) return hit[0];
    return comparesPasswordField(all, tags) ? app[0][0] : null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// 3. a hard-coded array standing in for a database
// ---------------------------------------------------------------------------------------------------------------------------
// Records people make (not a catalogue the creator curates): a list of these written into the code is sample data pretending to be a database.
const RECORD_NAME = /^(?:users?|accounts?|members?|customers?|clients?|orders?|bookings?|appointments?|reservations?|messages?|comments?|posts?|reviews?|entries|scores?|leaderboard|students?|submissions?|responses?|tickets?|expenses?|contacts?|friends?|rsvps?|guests?|votes?|bids?|chats?|conversations?|registrations?)$/i;
const SAMPLE_WORD = /mock|sample|dummy|fake|placeholder|demo|seed|initial|default/i;
const MAX_ARRAY_SCAN = 20_000, MAX_ARRAYS = 300;

/** The number of top-level object literals in the array literal that starts at `open` ("["), looking at most MAX_ARRAY_SCAN characters; -1 when it does not close in that range. */
function objectCount(src, open) {
    let depth = 0, n = 0;
    const end = Math.min(src.length, open + MAX_ARRAY_SCAN);
    for (let i = open; i < end; i++) {
        const ch = src[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            for (i++; i < end && src[i] !== ch; i++) if (src[i] === '\\') i++;
            continue;
        }
        if (ch === '[') depth++;
        else if (ch === '{') { if (depth === 1) n++; depth++; } else if (ch === '(') depth++;
        else if (ch === ']' || ch === '}' || ch === ')') { depth--; if (depth === 0) return n; }
    }
    return -1;
}
function hasMockDatabase(app) {
    for (const [p, , c] of app) {
        // a code comment that says "sample data" / "mock" / "demo" just before the array (comments are removed everywhere else, this is the one place they count)
        const marks = [];
        for (const m of c.matchAll(/(?:\/\/|\/\*)[^\n]{0,80}?\b(?:mock|sample|dummy|fake|demo)\w{0,8}[^\n]{0,80}/gi)) { marks.push(m.index + m[0].length); if (marks.length > 200) break; }
        let seen = 0;
        for (const m of c.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]{0,40})\s*=\s*\[/g)) {
            if (++seen > MAX_ARRAYS) break;
            const name = m[1];
            const base = name.replace(/^(?:mock|sample|dummy|fake|demo|seed|initial|default)_?/i, '').replace(/(?:Data|List|Array|Db|DB)$/, '');
            const recordish = RECORD_NAME.test(name) || RECORD_NAME.test(base);
            const sampleish = SAMPLE_WORD.test(name) || marks.some((e) => e <= m.index && m.index - e < 120 && !/[;{}]/.test(c.slice(e, m.index)));
            if (!recordish && !sampleish) continue;
            const open = m.index + m[0].length - 1;
            const n = objectCount(c, open);
            if (n < 2) continue;
            if (/\brole\s*:/.test(c.slice(open, open + 400))) continue; // a chat transcript for a model, not a database
            if (recordish || n >= 3) return p;
        }
    }
    return null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------------------------------------
/**
 * What the app pretends to be, all findings regardless of the request. [] when disabled, when the app really uses the platform
 * backend, or when nothing is found. The CALLER decides what to do with them: a fix pass and a label only when the request asked for
 * accounts or shared data (lib/capabilities.js); otherwise they are only recorded.
 * Returns [{ id, file }] in a fixed order (file is a path in the app, never content).
 */
export function backendFindings(files, { enabled = false } = {}) {
    if (!enabled || !files || realBackend(files)) return [];
    const app = appFiles(files);
    if (!app.length) return [];
    const out = [];
    const login = hasFakeLogin(app);
    if (login) out.push({ id: HONESTY_IDS.FAKE_LOGIN, file: login });
    const store = writesRecordsToDevice(app);
    if (store) out.push({ id: HONESTY_IDS.LOCAL_DB, file: store });
    const mock = hasMockDatabase(app);
    if (mock) out.push({ id: HONESTY_IDS.MOCK_DB, file: mock });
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

const LOCAL_LINE = '- Use localStorage to persist user data where it makes sense';
/**
 * The user-message rules with the localStorage line the generator always receives rewritten, so it does not contradict BACKEND_FIRST_RULES.
 * Unchanged when the line is not there.
 */
export const backendFirstBuildRules = (buildRules) => String(buildRules).replace(LOCAL_LINE, '- Use localStorage only for one person\'s settings and drafts on one device; data that must follow a person or be shared goes through the platform backend when the request asks for it (see "Real backend first")');
