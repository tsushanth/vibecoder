// No unprotected admin page (report item 7, 16 Dec 2026: a competitor shipped a public "Shop Manager" that let anyone edit products and
// read orders). Two parts:
//   - rules for the generator: a creator or admin view (product editing, order lists, settings) only behind vibe.auth with the maker check,
//     or, where the maker role is off, no admin view in the app at all (orders go to an inbox table the maker reads in VibeBuild, products
//     are constants changed by asking VibeBuild);
//   - a static check on the draft: an admin view without the maker gate is sent back once for a repair. It is "soft" (the build still ships
//     if the repair does not fix it) because the words it looks for can appear innocently; the publish sheet's security line is the backstop.
// Off unless ADMIN_GUARD_ENABLED is exactly "true".

export const adminGuardOn = (env = process.env) => env.ADMIN_GUARD_ENABLED === 'true';

const OWN_FILE = (p) => /\.(html?|js|mjs)$/i.test(p) && !/(^|\/)(vibe|vibedata|vibe-verify|vibe-hooks)\.js$|(^|\/)vendor\/|\.min\./i.test(p);

// What an admin view looks like in markup or code: its visible title, or an id, class, hash route or path naming it. Plain words in a
// sentence ("no admin needed") are not enough on their own.
const VIEW_WORDS = String.raw`(?:admin(?:istrator)?(?:\s+(?:panel|page|area|view|dashboard|mode))?|shop\s+manager|store\s+manager|owner\s+(?:panel|dashboard|area|view|settings|mode)|manage\s+(?:products|items|orders|menu|stock|inventory|the\s+shop)|edit\s+products|all\s+orders|order\s+(?:list|inbox|dashboard)|orders\s+dashboard)`;
const ADMIN_TEXT = new RegExp(String.raw`>\s*(?:[^<>\w]{0,4})${VIEW_WORDS}\s*(?:[^<>\w]{0,4})<`, 'i');
const ADMIN_ATTR = /\b(?:id|class|data-view|data-page|data-tab|data-route|name)\s*=\s*["'][^"']*\b(?:admin|shop-?manager|store-?manager|owner-?(?:panel|dashboard|area|view))\b[^"']*["']/i;
const ADMIN_ROUTE = /["'`](?:#|\/)(?:admin|manage|manager|owner|dashboard\/orders)\b[\w/-]*["'`]/i;
const MAKER_GATE = /\bvibe\.auth\.isMaker\s*\(|\.maker\s*(?:===?\s*true|\)|&&|\?)/;

/** Where the draft has an admin view: { file, why } or null. */
export function findAdminView(files) {
    for (const [p, c] of Object.entries(files || {})) {
        if (!OWN_FILE(p) || typeof c !== 'string') continue;
        if (ADMIN_TEXT.test(c)) return { file: p, why: 'title' };
        if (ADMIN_ATTR.test(c)) return { file: p, why: 'markup' };
        if (ADMIN_ROUTE.test(c)) return { file: p, why: 'route' };
    }
    return null;
}

export const hasMakerGate = (files) => Object.entries(files || {}).some(([p, c]) => OWN_FILE(p) && typeof c === 'string' && MAKER_GATE.test(c));

/** Problems for the repair pass, or [] (on: ADMIN_GUARD_ENABLED; maker: the maker role is on for this build). */
export function adminProblems(files, { on = false, maker = false } = {}) {
    if (!on) return [];
    const view = findAdminView(files);
    if (!view) return [];
    if (maker && hasMakerGate(files)) return [];
    return [maker
        ? `the admin view in ${view.file} can be opened by anyone. Show it only after vibe.auth.isMaker() resolves true (sign-in first, then the check), hide it and its link from everyone else, and keep its data in maker_write or inbox tables so the server refuses anyone else`
        : `the app has an admin view in ${view.file} that anyone can open. Remove it: send orders and messages into a vibe.db table with access "inbox" (the maker reads it in VibeBuild), and keep products, prices and settings as constants in the code (the maker changes them by asking VibeBuild)`];
}

/** Wraps a check function: an unprotected admin view fails the draft softly (repaired once, never costs the person their app). */
export function withAdminCheck(check, { on = false, maker = false } = {}) {
    if (!on) return check;
    return async (files, ...rest) => {
        const problems = adminProblems(files, { on, maker });
        const r = await check(files, ...rest);
        if (!problems.length) return r;
        if (r && r.ok === false && !r.soft) return { ...r, problems: [...(r.problems || []), ...problems] };
        return { ok: false, soft: true, hasApp: true, problems: [...(r && r.ok === false ? r.problems || [] : []), ...problems] };
    };
}

export const ADMIN_RULES_MAKER = `
## Admin views (never open to visitors)
A view for the person who made the app (editing products or a menu, reading orders or messages, settings) is shown ONLY to the maker:
- Gate it on the server's answer: sign in with vibe.auth, then show it only if await vibe.auth.isMaker() is true. Everyone else never sees it or a link to it (no "Admin" button for visitors; a small "Sign in" link in the footer is enough).
- Its data: things the maker publishes and visitors only read (products, menu, announcements) go in a table with access "maker_write" (anyone reads, only the maker writes). Things visitors send (orders, messages, bookings) go in a table with access "inbox" (each visitor sees only their own; the maker reads all of them, in the app's admin view and in VibeBuild).
- Never build an admin view that works without sign-in, behind a password typed in the page, or behind a check done only in the browser.
`;

export const ADMIN_RULES_NO_MAKER = `
## Admin views (never open to visitors)
Do not build an admin, manager or owner view inside the app (no product editing, order list or settings screen a visitor could open).
- Orders, messages and bookings visitors send go in a vibe.db table with access "inbox": the maker reads them in VibeBuild.
- Products, prices, the menu and settings are constants in the code; the maker changes them by asking VibeBuild for a change.
- Never protect a page with a password typed in the page or a check done only in the browser.
`;

export const withAdminRules = (rules, { on = false, maker = false } = {}) => (on ? `${rules}\n${maker ? ADMIN_RULES_MAKER : ADMIN_RULES_NO_MAKER}` : rules);
