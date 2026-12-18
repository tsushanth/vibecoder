// The pre-publish security scan (v2): what the publish sheet lists before an app goes live. No model call: it reads the project's stored
// bundle (the app's own files and vibe.schema.json) and reports plain findings, each { kind, severity, file, tables?, detail?, fix? }.
//
//   kind                 severity  what it means
//   public_admin         serious   an admin / manager / orders / owner view in the app, and nothing in the code shows it only to the
//                                  maker (vibe.auth.isMaker(), or `.maker` on vibe.auth.user()). Hidden-by-CSS or hash-route views count:
//                                  anyone can open them from the page's own code.
//   page_password        serious   that view is guarded only by a password, PIN or code written in the page (anyone can read it).
//   secret_in_code       serious   a credential-shaped value (provider key, private key, service-role token) in the app's own files.
//                        warning   a Google browser key (AIza...): meant to sit in pages, but only safe when restricted to the app's address.
//   anyone_can_delete    serious   a table whose access level lets people other than a row's author delete rows (no level of today does:
//                                  kept so a future level is reported the day it ships), or vibe.api DELETE to a connector with no vibe.db.
//   anyone_can_write     serious   a guest table (anyone with the link adds rows, no sign-in) that holds the maker's own content: products,
//                                  prices, the menu, settings, announcements, accounts. Visitors could add fake products or settings.
//   open_guest_writes    warning   a guest table that is not a usual "visitors send this" table (votes, orders, messages, bookings, list
//                                  items...), or a guest table with columns a visitor should not set (status, paid, price, role...).
//   payment_from_url     serious   the app treats the address bar (?vibe_pay=success, ?paid=1, ?success=true) as proof of payment, with no
//                                  vibe.pay.confirm() (the platform's server-side check) anywhere in the code.
//
// What the platform's access levels allow (platform/data/query.js authorize()):
//   owner, inbox, authenticated, public_read: signed-in people add rows; each changes or deletes only their own (inbox: the maker all).
//   maker_write: only the maker adds, changes or deletes.  guest: ANYONE adds (no sign-in); only a signed-in author changes or deletes
//   their own rows, so guest rows (which have no author) can never be changed or deleted from the browser.  private: no browser access.
//   submit: ANYONE sends one row (no sign-in) through the proxy's guarded path (name and contact checked, honeypot, rate limits, dedupe);
//   only the maker reads, changes or deletes, so it is not an open door of the kind judged here.
// So no level lets a stranger change or delete someone else's rows; the open door is guest inserts, which the two guest kinds judge.
//
// Heuristics on code shapes and English plus common words: they catch the plain cases and can miss disguised ones. Every pattern is
// bounded and every file is capped, so the cost is linear in the bundle size.
import { readTextFiles } from './bundleZip.js';
import { schemaFromBundle } from './bundleSchema.js';
import { extractSecrets } from './vendor/capture.js';
import { isOwnFile, adminViewIn, hasMakerGate, tablesAnyoneCanDelete } from './securityCheck.js';

export const SCAN_VERSION = 2;
export const SERIOUS = 'serious';
export const WARNING = 'warning';
export const SCAN_KINDS = Object.freeze(['public_admin', 'page_password', 'secret_in_code', 'anyone_can_delete', 'anyone_can_write', 'open_guest_writes', 'payment_from_url']);

export const scanEnabled = (env = process.env) => env.SECURITY_SCAN_ENABLED === 'true';

const MAX_FILE = 400_000;
const cap = (s) => (s.length > MAX_FILE ? s.slice(0, MAX_FILE) : s);

// ---- page_password: the admin view opens with a secret written in the page
// const ADMIN_PASSWORD = 'shop123'; if (pw === 'letmein'); prompt('Admin password') ... === '1234'
const PASS_CONST = /\b(?:const|let|var)\s+[A-Za-z_$][\w$]{0,30}(?:pass(?:word|code|wd)?|pin|secret|admin_?code|access_?code)[\w$]{0,20}\s*=\s*["'`][^"'`\n]{1,64}["'`]/i;
const PASS_COMPARE = /(?:pass(?:word|code|wd)?|\bpin\b|secret|admin_?code|access_?code)[^\n;{}=<>]{0,30}[!=]==?\s*["'`][^"'`\n]{1,64}["'`]|["'`][^"'`\n]{1,64}["'`]\s*[!=]==?\s*[^\n;{}=<>]{0,30}(?:pass(?:word|code|wd)?|\bpin\b|secret)/i;
// { adminCode: "1234" }, owner_pin = '0000', managerPassword: "x"
const PASS_PROP = /\b(?:admin|owner|manager|staff)_?(?:pass(?:word|code|wd)?|pin|code|key|secret)["']?\s*[:=]\s*["'`][^"'`\n]{1,64}["'`]/i;
const PASS_PROMPT = /\bprompt\s*\(\s*["'`][^"'`\n]{0,80}(?:password|passcode|pin|contraseña|senha|mot de passe|passwort|kata sandi)/i;

/** True when some code opens a view with a password, PIN or code written in the page. */
export function pagePasswordIn(allText) {
    const s = String(allText || '');
    return PASS_CONST.test(s) || PASS_COMPARE.test(s) || PASS_PROP.test(s) || (PASS_PROMPT.test(s) && /[!=]==?\s*["'`]/.test(s));
}

// ---- secret_in_code
// Shapes not in the vault's capture list (lib/vendor/capture.js keeps the ones people paste into chat).
const MORE_SECRETS = [
    { kind: 'private_key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
    { kind: 'stripe_test', re: /\b[sr]k_test_[A-Za-z0-9]{16,}/ },
    { kind: 'telegram_bot', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/ },
    { kind: 'sendgrid', re: /\bSG\.[A-Za-z0-9_-]{16,32}\.[A-Za-z0-9_-]{30,64}\b/ },
    { kind: 'huggingface', re: /\bhf_[A-Za-z0-9]{30,}\b/ },
    { kind: 'groq', re: /\bgsk_[A-Za-z0-9]{40,}\b/ },
    { kind: 'replicate', re: /\br8_[A-Za-z0-9]{30,}\b/ },
    { kind: 'xai', re: /\bxai-[A-Za-z0-9]{40,}\b/ },
    { kind: 'mailgun', re: /\bkey-[0-9a-f]{32}\b/ },
    { kind: 'twilio', re: /\bSK[0-9a-f]{32}\b/ },
    { kind: 'discord_bot', re: /\b[MN][A-Za-z\d]{23,25}\.[\w-]{6}\.[\w-]{27,38}\b/ },
];
const QUOTED_SECRET = /\b(?:api[_-]?key|apikey|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret|bearer)["']?\s*[:=]\s*["'`]([A-Za-z0-9_\-+/=.]{20,})["'`]/gi;
const PLACEHOLDER = /x{4,}|\*{4,}|your|placeholder|example|sample|dummy|insert|replace|changeme|^(?:sk|pk|key)[-_](?:test[-_])?\.{3}|(.)\1{9,}|0123456789|abcdefghij/i;

function jwtRole(token) {
    try {
        const payload = JSON.parse(Buffer.from(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
        return typeof payload?.role === 'string' ? payload.role : null;
    } catch { return null; }
}

/** The worst secret in one file's text: { severity, detail } or null. Never returns or logs the value itself. */
export function secretFinding(text) {
    const s = cap(String(text || ''));
    let warning = null;
    for (const f of extractSecrets(s).found) {
        if (f.kind === 'generic') continue;
        if (PLACEHOLDER.test(f.value)) continue;
        if (f.kind === 'jwt') {
            const role = jwtRole(f.value);
            if (role === 'anon' || role === 'authenticated') continue; // a Supabase anon key is public by design
            return { severity: SERIOUS, detail: 'token' };
        }
        if (f.kind === 'google') { warning = warning || { severity: WARNING, detail: 'google_browser_key' }; continue; }
        return { severity: SERIOUS, detail: f.kind };
    }
    for (const { kind, re } of MORE_SECRETS) {
        const m = re.exec(s);
        if (m && !PLACEHOLDER.test(m[0])) return { severity: SERIOUS, detail: kind };
    }
    for (const m of s.matchAll(QUOTED_SECRET)) {
        const v = m[1];
        if (/\d/.test(v) && /[A-Za-z]/.test(v) && !PLACEHOLDER.test(v) && !/^(?:pk_|AIza)/.test(v)) return { severity: SERIOUS, detail: 'assigned_key' };
    }
    return warning;
}

// ---- guest tables
// Names of tables visitors are meant to fill: votes, orders, messages, bookings, list items, scores... (English plus common Spanish,
// Portuguese, French, German words; anything else is judged by the second list or reported as a warning).
const VISITOR_TABLE = /^(?:votes?|ballots?|poll_?votes|responses?|answers?|submissions?|entries|entry|orders?|order_?items|requests?|bookings?|reservations?|appointments?|rsvps?|signups?|registrations?|attendees?|guests?|participants?|players?|scores?|high_?scores|leaderboard|results?|messages?|chat(?:_messages)?|comments?|reviews?|ratings?|feedback|suggestions?|ideas?|guesses|items?|list_?items|shopping(?:_list)?(?:_items)?|tasks?|todos?|wishes|wishlist|likes?|reactions?|check_?ins?|guestbook|posts?|notes?|photos?|uploads?|claims?|pledges?|donations?|contacts?|inquiries|enquiries|leads?|votos?|pedidos?|reservas?|mensajes?|comentarios?|respuestas?|commandes?|messages|reponses?|bestellungen|stimmen|nachrichten|encomendas?|mensagens?|respostas?)$/i;
// What a group's shared list or board is made of (the worker's shared apps): shopping, groceries, packing, chores, to-dos, a list
// (English plus the Spanish, Portuguese, French, German and Italian words the model uses for them).
const GROUP_LIST = /^(?:shopping|groceries|grocery|packing|chores?|todos?|to_?dos?|lists?|list_?items|tasks?|purchases?|bought|picks?|signups?|claims?|compras?|lista_?(?:de_)?compras|listas?|tareas|tarefas|courses|liste_?(?:de_)?courses|listes?|taches|einkauf(?:e|s|sliste)?|einkaufsliste|aufgaben|spesa|lista_?spesa)$/i;
// Names of tables that hold the maker's own content: products, prices, settings... A guest table of this kind lets anyone add to it.
const MAKER_TABLE = /^(?:products?|product_?catalog|catalog(?:ue)?|inventory|stock|menu(?:_items)?|dishes|prices?|pricing|plans?|settings?|config(?:uration)?|options_?admin|site_?settings|shop(?:_settings)?|store(?:_settings)?|announcements?|news|pages?|content|services?|staff|admins?|users?|accounts?|roles?|permissions?|coupons?|discounts?|productos?|precios?|configuracion|ajustes|produtos?|configuracoes|produits?|prix|parametres|produkte|preise|einstellungen)$/i;
const SCORE_TABLE = /^(?:scores?|high_?scores?|leaderboards?|rankings?|results?|records?|puntuaciones|recordes|classement|bestenliste|rekorde)$/i;
const SCORE_NUMBER = /^(?:total|points|amount)$/i;
// Columns a visitor should not set on a row they add: a price, a payment state, a role.
const TRUST_COLUMN = /^(?:status|state|paid|is_?paid|payment_?status|approved|is_?approved|verified|is_?verified|confirmed|price|amount|total|discount|role|is_?admin|admin|owner|maker|winner|is_?winner|points|credits?|balance)$/i;

function guestTables(spec) {
    const tables = spec && typeof spec === 'object' && spec.tables && typeof spec.tables === 'object' ? spec.tables : {};
    return Object.entries(tables).filter(([, d]) => d && typeof d === 'object' && d.access === 'guest').map(([name, d]) => ({ name, columns: d.columns && typeof d.columns === 'object' ? Object.keys(d.columns) : [] }));
}

/** { makerContent: [names], unusual: [names], trusted: [{table, columns}] } for the schema's guest tables. */
export function guestFindings(spec) {
    const makerContent = []; const unusual = []; const trusted = [];
    for (const t of guestTables(spec)) {
        const base = t.name.replace(/^(?:app_|my_|shop_|store_)/i, '');
        // shared apps keep each change as a new guest row (lib/sharedapps.js in the worker): shopping_events, family_items, chore_log
        const core = base.replace(/^(?:family_|team_|group_|shared_|house_|household_|class_|office_|familia_|famille_|familie_|famiglia_)/i, '').replace(/_(?:events?|log|logs|actions?|changes?|updates?|checks?|ticks?|marks?|history|items?|lists?|eventos?|eventi|evenements?|ereignisse|registros?|historial|historico|familia|famille|familie|famiglia)$/i, '') || base;
        if (MAKER_TABLE.test(t.name) || MAKER_TABLE.test(base)) { makerContent.push(t.name); continue; }
        const last = base.split('_').pop(); // quiz_scores, game_votes: what the rows are is the last word
        if (!VISITOR_TABLE.test(t.name) && !VISITOR_TABLE.test(base) && !VISITOR_TABLE.test(core) && !GROUP_LIST.test(core) && !VISITOR_TABLE.test(last)) unusual.push(t.name);
        // in a score table, "total" and "points" are the game's numbers, not money: a leaderboard anyone can post to is the point of it
        const scoreTable = SCORE_TABLE.test(base) || SCORE_TABLE.test(last);
        const cols = t.columns.filter((c) => TRUST_COLUMN.test(c) && !(scoreTable && SCORE_NUMBER.test(c)));
        if (cols.length) trusted.push({ table: t.name, columns: cols });
    }
    return { makerContent, unusual, trusted };
}

// ---- payment_from_url
const CONFIRM_CALL = /\bvibe\s*\.\s*pay\s*\.\s*confirm\s*\(/;
const VIBE_PAY_RETURN = /\bvibe_pay\b[\s\S]{0,200}?\bsuccess\b|\bsuccess\b[\s\S]{0,200}?\bvibe_pay\b/;
const URL_READ = /\blocation\s*\.\s*(?:search|hash|href)\b|\bURLSearchParams\b/;
// a query value that says "paid": ?paid=1, ?payment=success, ?success=true, params.get('paid'), get("payment_status")
const PAID_PARAM = /[?&](?:paid|payment(?:_status)?|success|purchased|purchase|checkout|premium|unlock(?:ed)?|pro)=(?:1|true|yes|ok|success|paid|complete(?:d)?)\b|\.get\(\s*["'`](?:paid|payment(?:_status)?|success|purchased|purchase|checkout|premium|unlock(?:ed)?|session_id)["'`]\s*\)/i;
// what the app does with it: unlocks, marks paid, shows a thank-you for a payment
const UNLOCK = /\b(?:is_?paid|paid|premium|is_?pro|unlock(?:ed)?|purchased|has_?paid|payment_?(?:ok|done|success|complete))\s*[:=]\s*(?:true|1|["'`](?:true|yes|paid)["'`])|setItem\(\s*["'`][^"'`]{0,40}(?:paid|premium|pro|unlock|purchase)[^"'`]{0,40}["'`]|(?:payment|purchase)\s+(?:successful|complete(?:d)?|confirmed|received)|thank(?:s| you) for (?:your )?(?:payment|purchase)/i;

/** True when the code takes the address bar as proof of a payment and never asks the platform. */
export function paymentFromUrl(allText) {
    const s = String(allText || '');
    if (CONFIRM_CALL.test(s)) return false;
    if (VIBE_PAY_RETURN.test(s)) return true;
    return URL_READ.test(s) && PAID_PARAM.test(s) && UNLOCK.test(s);
}

// ---- fix instructions, fixed English templates (only a file name and table names are filled in, both cleaned)
const safeName = (v) => String(v || '').replace(/[^A-Za-z0-9_./-]/g, '').slice(0, 60);
const tableList = (ts) => (ts || []).map(safeName).filter(Boolean).slice(0, 5).join(', ');

export function fixWords(f) {
    const where = f.file ? ` (${safeName(f.file)})` : '';
    switch (f.kind) {
        case 'public_admin':
            return `Security fix: the admin view${where} can be opened by anyone. Show it, and any button or link to it, only to me, the app's maker: sign in with vibe.auth and show it only when await vibe.auth.isMaker() is true. Keep what visitors send in an "inbox" table and what I publish in a "maker_write" table so the server refuses everyone else. Change nothing else.`;
        case 'page_password':
            return `Security fix: the admin view${where} is protected only by a password or code written in the page, and anyone can read it in the code. Remove that password check and show the admin view only when await vibe.auth.isMaker() is true after signing in with vibe.auth. Keep its data in "maker_write" or "inbox" tables. Change nothing else.`;
        case 'secret_in_code':
            return `Security fix: a secret key is written in the app's code${where}, where anyone can read it. Remove the key from every file. If a feature needs it, call that service through a vibe.api connector so the platform adds the key on the server, or remove that feature and say in the app that it needs setting up. Change nothing else.`;
        case 'anyone_can_write':
            return `Security fix: anyone with the link can add rows to ${tableList(f.tables) || 'a table'}, which holds the app's own content. Change ${f.tables?.length > 1 ? 'those tables' : 'that table'} to access "maker_write" (everyone reads, only I change it) and show adding or editing it only when await vibe.auth.isMaker() is true. Change nothing else.`;
        case 'anyone_can_delete':
            return `Security fix: people other than a row's author can delete data${where}. Make every table one where each person changes or deletes only their own rows (or only I can, with "maker_write"), and remove any delete that is not limited that way. Change nothing else.`;
        case 'payment_from_url':
            return `Security fix: the app treats the address bar (for example ?vibe_pay=success or ?paid=1) as proof of payment, and anyone can type that. On the page buyers return to, call var r = await vibe.pay.confirm(); and thank, unlock or mark anything paid only inside if (r.paid). Change nothing else.`;
        default:
            return null;
    }
}

/**
 * Findings for the app's own files and its schema.
 * @param {{files:{name:string,text:string}[], schema?:object|null}} input
 */
export function scanFiles({ files, schema = null }) {
    const own = (files || []).filter((f) => f && typeof f.name === 'string' && typeof f.text === 'string' && isOwnFile(f.name));
    const ordered = [...own].sort((a, b) => (b.name === 'index.html') - (a.name === 'index.html') || a.name.localeCompare(b.name)).map((f) => ({ name: f.name, text: cap(f.text) }));
    const all = ordered.map((f) => f.text).join('\n');
    const out = [];
    const add = (f) => out.push(f.severity === SERIOUS ? { ...f, fix: { words: fixWords(f) } } : f);

    const adminFile = ordered.find((f) => adminViewIn(f.text));
    if (adminFile && !hasMakerGate(all)) {
        if (pagePasswordIn(all)) add({ kind: 'page_password', severity: SERIOUS, file: adminFile.name });
        else add({ kind: 'public_admin', severity: SERIOUS, file: adminFile.name });
    }

    let secret = null;
    for (const f of ordered) {
        const s = secretFinding(f.text);
        if (s && (!secret || (s.severity === SERIOUS && secret.severity !== SERIOUS))) secret = { ...s, file: f.name };
        if (secret?.severity === SERIOUS) break;
    }
    if (secret) add({ kind: 'secret_in_code', severity: secret.severity, file: secret.file, detail: secret.detail });

    const deletes = tablesAnyoneCanDelete(schema);
    if (deletes.length) add({ kind: 'anyone_can_delete', severity: SERIOUS, file: 'vibe.schema.json', tables: deletes });
    else if (!/\bvibe\s*\.\s*db\b/.test(all)) {
        const delFile = ordered.find((f) => /\bvibe\s*\.\s*api\s*\([\s\S]{0,400}?\bmethod\s*:\s*["'`]delete["'`]/i.test(f.text));
        if (delFile) add({ kind: 'anyone_can_delete', severity: SERIOUS, file: delFile.name });
    }

    const g = guestFindings(schema);
    if (g.makerContent.length) add({ kind: 'anyone_can_write', severity: SERIOUS, file: 'vibe.schema.json', tables: g.makerContent });
    const loose = [...new Set([...g.unusual, ...g.trusted.map((t) => t.table)])];
    if (loose.length) add({ kind: 'open_guest_writes', severity: WARNING, file: 'vibe.schema.json', tables: loose, ...(g.trusted.length && { columns: [...new Set(g.trusted.flatMap((t) => t.columns))].slice(0, 8) }) });

    if (paymentFromUrl(all)) {
        const payFile = ordered.find((f) => VIBE_PAY_RETURN.test(f.text) || (URL_READ.test(f.text) && PAID_PARAM.test(f.text))) || ordered[0];
        add({ kind: 'payment_from_url', severity: SERIOUS, file: payFile?.name || null });
    }
    const rank = (k) => SCAN_KINDS.indexOf(k);
    return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === SERIOUS ? -1 : 1) || rank(a.kind) - rank(b.kind));
}

/** { findings, files, tables } for a stored base64 zip bundle, or null when the bundle or its schema cannot be read (never "clean"). */
export function scanBundle(bundle) {
    const r = readTextFiles(bundle, isOwnFile);
    if (r.status !== 'ok') return null;
    const s = schemaFromBundle(bundle);
    if (s.status === 'unreadable') return null;
    const schema = s.status === 'found' ? s.spec : null;
    return { findings: scanFiles({ files: r.files, schema }), files: r.files.length, tables: schema?.tables && typeof schema.tables === 'object' ? Object.keys(schema.tables).length : 0 };
}
