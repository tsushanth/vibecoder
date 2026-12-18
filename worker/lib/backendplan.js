// What the builder does when a request asks for accounts, or for data that follows a person or is shared (BACKEND_RULES_ENABLED,
// off unless exactly "true": with it off no prompt, check or file changes). It does three things, all deterministic and free:
//   1. rules: for a new app the lines that say to keep data in localStorage become a choice (device by default; the platform when the
//      request asks for accounts, another device or sharing). A request that plainly asks for it (lib/backendneeds.js, keyword
//      based, so it misses many wordings) also gets the platform backend section as mandatory. Other changes keep their prompt.
//   2. one repair: a first draft that ignores that, or declares a table other people could read when they should not, is sent back.
//      A working draft is never lost because it keeps data on the device.
//   3. a floor: the generated schema is untrusted model output. Whatever the model does, a build never ships a table every signed-in
//      person can read and write, contact details in a public table, a wider access than the app already had, or a column for
//      passwords, card numbers or government id numbers. These are checks on names, so they will miss cases.
import { analyzeNeeds } from './backendneeds.js';
import { SCHEMA_FILE } from './dataschema.js';
import { INBOX_ACCESS_RULE, NO_INBOX_PROBLEM } from './inbox.js';
import { addDeviceNotice, removeDeviceNotice, noticeLanguage } from './devicenotice.js';
import { groupRequiredRules, groupIdentity } from './sharedapps.js';
import { submitOn, submitRequiredRules, submitNoticeLanguage, SUBMIT_TURN_RULE, NO_SUBMIT_PROBLEM } from './submitmode.js';

const TEXT_FILE = /\.(html?|js|mjs)$/i;
const isSdk = (p) => p.split('/').pop() === 'vibe.js';
const sdkUses = (files, re) => Object.entries(files).some(([p, c]) => TEXT_FILE.test(p) && !isSdk(p) && typeof c === 'string' && re.test(c));
const schemaPath = (files) => Object.keys(files || {}).find((p) => p.split('/').pop() === SCHEMA_FILE);

/** True when the app signs people in and keeps its records through the platform: vibe.auth, vibe.db and a schema file. */
export function usesPlatformBackend(files) {
    return sdkUses(files, /\bvibe\.auth\b/) && sdkUses(files, /\bvibe\.db\b/) && !!schemaPath(files);
}
/** True when the app keeps its records in platform tables (vibe.db and a schema file), with or without sign-in (a shared app with "guest" tables needs none). */
export const usesPlatformTables = (files) => sdkUses(files, /\bvibe\.db\b/) && !!schemaPath(files);

export const REFERENCE_SCHEMA = '{"version":1,"tables":{"posts":{"access":"public_read","columns":{"author":{"type":"text","required":true},"text":{"type":"text","required":true}},"indexes":[["author"]]}}}';
export const REFERENCE_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Community board</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px}.hide{display:none}li{padding:6px 0;border-bottom:1px solid #ddd}</style>
<script src="vibe.js"></script></head>
<body>
<h1>Community board</h1>
<p>Everything posted here is visible to everyone.</p>
<section id="signin" class="hide"><input id="email" type="email" placeholder="you@example.com"><button id="send" type="button">Send sign-in link</button><p id="signinMsg"></p></section>
<section id="compose" class="hide"><p><span id="who"></span> <button id="signout" type="button">Sign out</button></p>
<input id="name" placeholder="Display name (shown with your posts)" maxlength="40"><input id="entry" placeholder="Write something"><button id="add" type="button">Post</button></section>
<p><button id="refresh" type="button">Refresh</button></p>
<p id="status"></p><ul id="list"></ul>
<script>
var $ = function (id) { return document.getElementById(id); };
function show(user) {
  $('signin').className = user ? 'hide' : '';
  $('compose').className = user ? '' : 'hide';
  if (user) $('who').textContent = user.email;
}
function fail(e, el) {
  if (e && e.status === 401) { show(null); return; }
  el.textContent = e && e.status === 429 ? 'Too many requests, try again in a moment.' : e && e.status === 0 ? 'You are offline.' : 'Something went wrong, try again.';
}
function load() {
  $('status').textContent = 'Loading...';
  vibe.db.from('posts').select({ order: [{ col: 'created_at', dir: 'desc' }], limit: 50 }).then(function (r) {
    $('status').textContent = r.rows.length ? '' : 'Nothing here yet';
    $('list').innerHTML = '';
    r.rows.forEach(function (row) { var li = document.createElement('li'); li.textContent = row.author + ': ' + row.text; $('list').appendChild(li); });
  }).catch(function (e) { fail(e, $('status')); });
}
$('send').onclick = function () {
  vibe.auth.signIn($('email').value).then(function () { $('signinMsg').textContent = 'Check your email for the link'; })
    .catch(function (e) { fail(e, $('signinMsg')); });
};
$('signout').onclick = function () { vibe.auth.signOut().catch(function () {}); };
$('add').onclick = function () {
  var text = $('entry').value.trim(); var name = $('name').value.trim();
  if (!text) return;
  if (!name) { $('status').textContent = 'Type a display name first'; return; }
  vibe.db.from('posts').insert({ author: name, text: text }).then(function () { $('entry').value = ''; load(); }).catch(function (e) { fail(e, $('status')); });
};
$('refresh').onclick = load;
vibe.auth.onChange(show);
load();
vibe.auth.ready.then(function () { return vibe.auth.user(); }).then(show).catch(function () { show(null); });
</script></body></html>`;

// ---- the rules added to the prompt ----------------------------------------------------------------------------------------------

/** The two lines of the base rules that tell the model to keep records on the device; replaced only for a build that gets the backend block. */
export const LOCAL_LINES = Object.freeze({
    '- Self-contained: must work offline': '- Self-contained: no network calls other than the platform SDK described below',
    '- Use localStorage to persist data where appropriate': '- Keep the records this request asks to save or share with the platform tables described below; localStorage only for settings on this device',
});
/** The same two lines for a new app the detector says nothing about: the model decides, from the request. */
export const EITHER_LINES = Object.freeze({
    '- Self-contained: must work offline': '- Self-contained: works offline unless the request needs the platform SDK described below',
    '- Use localStorage to persist data where appropriate': '- Persist data in localStorage, unless the request asks for it to be saved to an account, reached from another device or seen by other people',
});
export const BUILD_LINE = '- Use localStorage to persist user data where it makes sense';
export const BUILD_LINE_EITHER = '- Persist user data in localStorage where it makes sense, unless the request asks for accounts or for data on a server';
export const DECIDE_RULE = '- WHERE DATA LIVES: only when this request asks for sign-in or accounts, for data to follow the person to another device, or for other people to see what someone saved, use the platform (vibe.auth, vibe.db, vibe.schema.json). Otherwise add no sign-in.';
export const BUILD_LINE_BACKEND = '- Keep the records this request asks to save or share in platform tables (vibe.db); localStorage only for settings on this device';
export const GROUP_TURN_RULE = '- THIS REQUEST IS SHARED BY A GROUP: follow "THIS REQUEST IS SHARED BY A GROUP" in the project rules (records in vibe.db, tables in vibe.schema.json that everyone with the link can read). A version that keeps those records only in localStorage, or in tables only their author can read, does not do what was asked: nobody would see anyone else\'s entries.';
export const TURN_RULE = '- THIS REQUEST ASKS FOR ACCOUNTS OR SAVED DATA: follow "THIS REQUEST NEEDS THE PLATFORM BACKEND" in the project rules (sign-in with vibe.auth, records in vibe.db, tables in vibe.schema.json). A version that keeps those records only in localStorage does not do what was asked.';

export function backendRequiredRules(needs, { inbox = false } = {}) {
    const scope = needs.scope === 'public' ? 'public' : 'personal';
    const open = scope === 'public';
    const what = open ? 'posts everyone can read' : needs.accounts ? "accounts (sign-in) with the person's own saved data" : "the person's own data kept on a server";
    const access = inbox && needs.scope === 'overview' ? INBOX_ACCESS_RULE : open
        ? `- Access: posts, comments and guestbook messages that are meant for everyone use "public_read" (anyone, signed in or not, reads all rows; only a row's author changes or deletes it). Any table holding something private (settings, drafts, saved items) uses "owner" (only its author sees it). NEVER use "authenticated": every signed-in person, which means anyone with an email address, could read every row. NEVER put a phone number, email address, street address, card or ID number, or a real full name in a "public_read" table: store only a display name the person typed into a field for the post (never the part of their email before the @, which is usually their real name), and tell them in the app that posts are public.`
        : `- Access: EVERY table uses "owner": the platform lets each signed-in person read and change only their own rows, and nobody can read anyone else's. NEVER use "authenticated" or "public_read" for this app: there is no admin role, so a table readable by everyone signed in would show each person's data to every other person who signs in with any email address. If the request also wants one person (a shop owner, a teacher, a group) to read other people's entries, that cannot be done here: do not fake it, and do not build an "all orders" or "all students" screen; each person sees only their own entries.`;
    return `
## THIS REQUEST NEEDS THE PLATFORM BACKEND (mandatory, overrides "WHEN NOT TO" above)
The request asks for ${what}. localStorage cannot do that: it keeps data on one phone only. Build this app on vibe.auth and vibe.db. The platform and its limits are real: no server code to write, no keys.
- index.html loads <script src="vibe.js"></script>. Write vibe.schema.json with a table for every kind of record the app keeps (orders, bookings, notes, scores, posts). Table names, column names and their types must be exactly what the code uses.
${access}
- Start: await vibe.auth.ready, then vibe.auth.user(); signed out shows the sign-in screen (email, "Send sign-in link", the "Check your email" message), signed in shows the app with the email and a Sign out button.${scope === 'public' ? ' The list of public posts is shown to signed-out visitors too; only posting needs sign-in.' : ' Do not show another person\'s data under any condition.'}
- Every record the request calls shared or per-person goes through vibe.db (insert, select, update, delete). localStorage is only for UI preferences. Never store passwords in rows.
- No table may have a column for passwords, card numbers or government id numbers, and a "public_read" table may not have columns for phone, email or address.
- Refresh lists after the person's own writes, on a visible Refresh button and when the tab becomes visible. No polling timers: the platform caps requests per app and day.
- Catch every call, show friendly states (loading, "Nothing here yet", offline, 401 back to sign-in, 429 slow down).
- Write every visible word in the language of the request.
Reference app that passes the platform checks (a public board; copy its structure and calls; change the tables, the access level as required above, the fields, the screens and the language to fit the request, and build the full app the request describes, not this sample):
<file path="index.html">
${REFERENCE_HTML}
</file>
<file path="vibe.schema.json">
${REFERENCE_SCHEMA}
</file>`;
}

export const OVERVIEW_RULES = `
## ONE PERSON CANNOT READ OTHER PEOPLE'S ENTRIES HERE
This request seems to need one person (an owner, a teacher, a group) to see what other people entered. The platform has no owner or admin role and no groups. Never use access "authenticated" or "public_read" for such records: anyone with an email address, or anyone at all, could read them. Where saved data helps each person, use "owner" tables for their own records, and let them hand an entry to the other person with a step they take themselves (mailto:, sms:, share or copy). Never build an "all orders" or "all students" screen, and never say the other person can see the entries.`;

// ---- the floor on generated schemas ---------------------------------------------------------------------------------------------

const RANK = { private: 0, owner: 1, submit: 1, public_read: 2, maker_write: 2, authenticated: 3, guest: 4 };
const CONTACT_PART = /^(phone|phones|telephone|tel|mobile|whatsapp|email|emails|mail|address|addresses|street|zip|zipcode|postcode|postal|iban|dob|birth|birthday|birthdate|token|secret|uid)$/;
const CONTACT_NAME = /phone|e_?mail|address|whatsapp|(^|_)(user|owner|account)_?(id|no|number)($|_)|date_of_birth/;
// never stored, whatever the access: passwords, payment card details, government id numbers
const FORBIDDEN_PART = /^(password|passwords|passwd|pwd|passcode|cvv|cvc|ssn|passport|cardnumber|creditcard)$/;
const FORBIDDEN_NAME = /password|(^|_)(card|credit_card|debit_card)_?(number|num|no)($|_)|(^|_)credit_?card($|_)|national_id|social_security|passport_?(number|num|no)($|_)/;
const parts = (c) => String(c).toLowerCase().split(/_+/);
export const isContactColumn = (c) => CONTACT_NAME.test(String(c).toLowerCase()) || parts(c).some((p) => CONTACT_PART.test(p));
export const isForbiddenColumn = (c) => FORBIDDEN_NAME.test(String(c).toLowerCase()) || parts(c).some((p) => FORBIDDEN_PART.test(p));

/** The tables of a schema file text, or {} when it cannot be read (the normal checks report that, and nothing unreadable is written). */
function tablesOf(text) {
    try {
        const t = JSON.parse(text)?.tables;
        return t && typeof t === 'object' && !Array.isArray(t) ? t : {};
    } catch { return {}; }
}
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const columnsOf = (def) => Object.keys(def?.columns && typeof def.columns === 'object' ? def.columns : {});

/**
 * What is wrong with one table, or null.
 * scope: of the request (analyzeNeeds). baseline: the tables the app already has on a change, null for a new app. A table that already
 * had this access and these columns is left alone, so existing apps keep working; only what a build adds or changes is held to the rules.
 */
function tableIssue(name, def, { scope, baseline, guest = false, submit = false }) {
    if (!def || typeof def !== 'object') return null;
    const was = own(baseline, name) ? baseline[name] : null;
    const kept = (c) => !!was && columnsOf(was).includes(c);
    const forbidden = columnsOf(def).filter((c) => isForbiddenColumn(c) && !kept(c));
    if (forbidden.length) return { kind: 'forbidden', columns: forbidden };
    const same = !!was && was.access === def.access;
    // an existing table never becomes readable by the app's maker: its rows were saved as private
    if (def.access === 'inbox' && was && was.access !== 'inbox') return { kind: 'inbox_existing', to: was.access };
    // customers send without sign-in: only into a new table of a customer-facing order, booking or contact request, with the level on.
    // An existing table never becomes one (its rows were saved under other rules); a table that already was one is left alone.
    if (def.access === 'submit' && !same && !(submit && !was)) return { kind: 'no_submit', to: was ? was.access : 'owner' };
    // an existing table is never opened further: rows already stored in it would become readable by more people
    if (was && own(RANK, def.access) && own(RANK, was.access) && RANK[def.access] > RANK[was.access]) return { kind: 'widened', to: was.access };
    if (def.access === 'authenticated') return same ? null : { kind: 'authenticated' };
    // anyone writes without signing in: only for a new table of a shared-group request, with the level switched on
    if (def.access === 'guest' && !same && !(guest && scope === 'group' && !was)) return { kind: 'no_guest', to: scope === 'group' || scope === 'public' ? 'public_read' : 'owner' };
    if (def.access === 'maker_write') { // anyone reads what the app's maker publishes: no contact details in it either
        const contact = columnsOf(def).filter((c) => isContactColumn(c) && !(same && kept(c)));
        return contact.length ? { kind: 'contact', columns: contact } : null;
    }
    if (def.access === 'public_read' || def.access === 'guest') {
        const contact = columnsOf(def).filter((c) => isContactColumn(c) && !(same && kept(c)));
        if (contact.length) return { kind: 'contact', columns: contact };
        if (!same && scope !== 'public' && scope !== 'group') {
            // a new build that did not ask for something public, or a change that adds a first public table without asking for one
            if (!baseline && (scope === 'personal' || scope === 'overview')) return { kind: 'not_public' };
            if (baseline && !Object.values(baseline).some((d) => d?.access === 'public_read')) return { kind: 'not_public' };
        }
    }
    return null;
}

const clip = (c) => (/^[A-Za-z0-9_]{1,41}$/.test(c) ? c : '(invalid name)');
const SAY = {
    forbidden: (n, i) => `table "${n}" has a column for passwords, card numbers or government id numbers (${i.columns.slice(0, 3).map(clip).join(', ')}): apps made here must never store these. Remove the column and every input that fills it (sign-in is vibe.auth, payments are vibe.pay)`,
    inbox_existing: (n, i) => `table "${n}" would become readable by the person who made the app: rows people already saved were private. Keep its access "${i.to}", and put what people send to the maker in a NEW table with access "inbox"`,
    widened: (n, i) => `table "${n}" would become readable by more people than before: rows people already saved would be exposed. Keep its access "${i.to}"`,
    authenticated: (n) => `table "${n}" uses access "authenticated": every signed-in person, which means anyone with an email address, can read and change ALL its rows. Use "owner" (each person sees only their own rows) or, for posts meant for the whole world, "public_read"`,
    contact: (n, i) => `public table "${n}" has columns with contact or personal details (${i.columns.slice(0, 3).map(clip).join(', ')}): anyone, even signed out, can read every row of a "public_read" table. Remove those columns or make the table "owner"`,
    no_submit: (n, i) => `table "${n}" uses access "submit" (customers send without signing in), which only a NEW table of a request that takes orders, bookings or messages from customers may use: use "${i.to}"`,
    no_guest: (n, i) => `table "${n}" uses access "guest" (anyone adds rows without signing in), which only a new table of an app a whole group shares may use: use "${i.to}"`,
    not_public: (n) => `table "${n}" uses access "public_read", so anyone on the internet can read every row, but nothing public was asked for: use access "owner"`,
};

function issuesOf(files, guard) {
    const p = schemaPath(files);
    if (!p) return [];
    return Object.entries(tablesOf(files[p])).map(([name, def]) => ({ name, issue: tableIssue(name, def, guard) })).filter((x) => x.issue);
}
export const schemaAccessProblems = (files, guard = {}) => issuesOf(files, guard).map((x) => SAY[x.issue.kind](clip(x.name), x.issue));

/** The schema with every access problem closed (forbidden columns cannot be closed this way and are left for the check to refuse). */
export function closeSchema(files, guard = {}) {
    const p = schemaPath(files);
    if (!p) return { files, closed: 0 };
    let spec;
    try { spec = JSON.parse(files[p]); } catch { return { files, closed: 0 }; }
    let closed = 0;
    for (const { name, issue } of issuesOf(files, guard)) {
        if (issue.kind === 'forbidden') continue;
        spec.tables[name].access = issue.kind === 'widened' || issue.kind === 'inbox_existing' || issue.kind === 'no_guest' || issue.kind === 'no_submit' ? issue.to : 'owner';
        closed++;
    }
    return closed ? { files: { ...files, [p]: JSON.stringify(spec) }, closed } : { files, closed: 0 };
}

/** True when the schema has tables and not one of them lets anyone but the author read (so a board or guestbook would show each person only their own entries). */
function hasInboxTable(files) {
    const p = schemaPath(files);
    return !!p && Object.values(tablesOf(files[p])).some((d) => d?.access === 'inbox');
}

function hasSubmitTable(files) {
    const p = schemaPath(files);
    return !!p && Object.values(tablesOf(files[p])).some((d) => d?.access === 'submit');
}

function noSharedTable(files) {
    const p = schemaPath(files);
    const defs = p ? Object.values(tablesOf(files[p])) : [];
    return defs.length > 0 && defs.every((d) => d?.access === 'owner' || d?.access === 'private');
}
export const NOT_SHARED_PROBLEM = 'the request is for something everyone can read (posts, messages, a shared list), but every table uses access "owner" or "private", so each person would see only their own entries and never what others wrote. Use "public_read" for the table that holds what everyone should see (never put contact details in it), and keep "owner" for private records';

export const GROUP_MISSING_PROBLEM = 'the request is for something a whole group uses together (votes and results, a shared list), but the app keeps everything on this device, so nobody sees what the others added. Build it on the platform: load <script src="vibe.js"></script>, write vibe.schema.json and keep those records with vibe.db in a table everyone with the link can read, as the "THIS REQUEST IS SHARED BY A GROUP" section shows. Keep everything else working';
export const BACKEND_MISSING_PROBLEM = 'the request asks for accounts or saved data on a server, but the app keeps everything on this device. Build it on the platform: load <script src="vibe.js"></script>, write vibe.schema.json, sign people in with vibe.auth and keep those records with vibe.db, as the "THIS REQUEST NEEDS THE PLATFORM BACKEND" section shows. Keep everything else working';

/**
 * One build's plan, or null when the switch or the platform is off.
 * kind/existing: a change is held to what the app already has. words: the person's own words (for a change, without the wrapper).
 */
export function createBackendPlan({ enabled, vibeOn, kind = 'generate', words, existing = null, inbox = false, shared = false, identity: chosen = null, submit = submitOn(), whatsapp = /whats ?app/i.test(String(words || '')) }) {
    if (!enabled || !vibeOn) return null;
    // shared: a request a whole group uses together gets shared tables (lib/sharedapps.js); without it such a request keeps its old scope.
    // chosen: how voters say who they are, when the maker answered that question ('name' or 'signin').
    const found = analyzeNeeds(words, { group: shared, submit });
    const needs = found.scope === 'group' && (chosen === 'name' || chosen === 'signin') ? { ...found, identity: chosen } : found;
    const group = needs.scope === 'group';
    const identity = group ? groupIdentity(needs, { guest: shared }) : null;
    const edit = kind !== 'generate';
    const before = edit ? schemaPath(existing || {}) : null;
    // customers send orders, bookings or messages to the maker: without sign-in (a "submit" table) unless the request asks for customer
    // accounts in its own words, which keeps sign-in (an "inbox" table)
    const sent = needs.backend && needs.scope === 'overview' && needs.pairs;
    const anon = submit && sent && !needs.accounts;
    const guard = { scope: needs.scope, baseline: edit ? (before ? tablesOf(existing[before]) : {}) : null, guest: shared, submit: anon };
    const delivered = (files) => (anon || (group && identity === 'name') ? usesPlatformTables(files) : usesPlatformBackend(files));
    // someone must read what other people entered: with the inbox level that is built (in the dashboard), without it it is only explained
    const inboxed = inbox && sent && !anon;
    const required = needs.backend && (needs.scope !== 'overview' || inboxed || anon);
    const state = { closed: 0 };
    return {
        needs,
        required,
        /** The project rules (system prompt). */
        rules(base) {
            const swap = (lines) => Object.entries(lines).reduce((s, [from, to]) => s.replace(from, to), base);
            if (group) return `${swap(LOCAL_LINES)}\n${groupRequiredRules(needs, { guest: shared })}`;
            if (anon) return `${swap(LOCAL_LINES)}\n${submitRequiredRules({ whatsapp, lang: submitNoticeLanguage(words) })}`;
            if (required) return `${swap(LOCAL_LINES)}\n${backendRequiredRules(needs, { inbox: inboxed })}`;
            if (needs.backend) return `${base}\n${OVERVIEW_RULES}`;
            return edit ? base : swap(EITHER_LINES);
        },
        /** What changes in the request itself: null leaves it as it was. */
        turn: required ? { replace: [BUILD_LINE, BUILD_LINE_BACKEND], rule: group ? GROUP_TURN_RULE : anon ? SUBMIT_TURN_RULE : TURN_RULE }
            : !needs.backend && !edit ? { replace: [BUILD_LINE, BUILD_LINE_EITHER], rule: DECIDE_RULE } : null,
        /**
         * base: the result of the normal checks. pass: 0 for a first draft, 1 and up after a repair, undefined for any other caller
         * (the check-and-repair loop), which is held to the floor without being asked to add a backend.
         */
        check(files, base, pass) {
            const found = issuesOf(files, guard);
            const missing = required && pass === 0 && !delivered(files);
            const noInbox = !missing && inboxed && pass === 0 && !hasInboxTable(files);
            const noSubmit = !missing && anon && pass === 0 && !hasSubmitTable(files);
            // the request wants other people to read what one person wrote, and no table lets them (what a second signed-in person would see)
            const unshared = !missing && required && (needs.scope === 'public' || group) && pass === 0 && noSharedTable(files);
            // after a repair the open tables are closed by finish(); a forbidden column cannot be, so it still fails
            const refuse = pass > 0 ? found.filter((x) => x.issue.kind === 'forbidden') : found;
            if (!refuse.length && !missing && !unshared && !noInbox && !noSubmit) return base;
            const problems = [...(base.ok ? [] : base.problems || []), ...refuse.map((x) => SAY[x.issue.kind](clip(x.name), x.issue)), ...(missing ? [group ? GROUP_MISSING_PROBLEM : BACKEND_MISSING_PROBLEM] : []), ...(unshared ? [NOT_SHARED_PROBLEM] : []), ...(noInbox ? [NO_INBOX_PROBLEM] : []), ...(noSubmit ? [NO_SUBMIT_PROBLEM] : [])];
            // soft: only the missing backend (or the sharing) is wrong, so the draft works and is delivered if the repair does no better
            return { ok: false, hasApp: true, problems, ...(!refuse.length && (base.ok || base.soft) && { soft: true }) };
        },
        /** The files to deliver, and what to record (codes and counts only). */
        finish(files) {
            const out = closeSchema(files, guard);
            state.closed = out.closed;
            const used = delivered(out.files);
            // asked for accounts or shared data, delivered on this device only: the app and the creator are told, in the request's language.
            // An app that now keeps its data on the platform loses an earlier notice; any other change keeps it.
            const notice = needs.backend && !used ? addDeviceNotice(out.files, noticeLanguage(words)) : null;
            const shipped = notice ? notice.files : used ? removeDeviceNotice(out.files).files : out.files;
            const lang = notice && (notice.added || notice.present) ? noticeLanguage(words) : null;
            return { files: shipped, record: { scope: needs.scope, asked: needs.backend, used, ...(identity && { identity }), ...(inboxed && { inbox: hasInboxTable(out.files) }), ...(anon && { submit: hasSubmitTable(out.files) }), ...(out.closed && { closed: out.closed }), ...(lang && { deviceOnly: true, notice: lang }) } };
        },
    };
}
