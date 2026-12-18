// The "inbox" access level in generated apps: a table people send things into for the person who made the app. In the browser it behaves
// like "owner" (each person sees only their own rows); the maker reads every row in the VibeBuild dashboard and never inside the app.
// Everything here is off unless INBOX_ENABLED is exactly "true" (the platform proxy has a switch of its own and refuses the level without it).

export const inboxOn = (env = process.env) => env.INBOX_ENABLED === 'true';

/** Draft wording, shown beside the button that sends something into an inbox table. Needs the owner's exact-text OK before the switch is turned on. */
export const INBOX_SEND_NOTICE = 'What you send here, and your email address, can be seen by the person who made this app.';

export const inboxTableNames = (spec) => Object.entries(spec?.tables || {}).filter(([, t]) => t?.access === 'inbox').map(([n]) => n);

/** Added to the platform rules (lib/vibe.js) when the level is on. */
export const VIBE_INBOX_RULE = `
- Access level "inbox" (only for a NEW table that holds what people send to the person who made the app: orders, requests, messages, bookings, sign-ups): in the app it works like "owner" (each signed-in person sees and changes only their own rows); the person who made the app reads all of them in the VibeBuild dashboard, never inside the app. Everything before the send works for a visitor who is not signed in: the menu, products, times and the form itself show to everyone who opens the link; sign-in is asked for only when they press send, and what they typed is kept through it. Never open the app on a sign-in screen. Never switch a table the app already has to "inbox". An inbox table never has columns for passwords, card numbers, government id numbers or health records. Next to the button that sends something into an inbox table, show exactly this notice: "${INBOX_SEND_NOTICE}"`;

/** The access rule of a request that needs the maker to read what other people entered. */
export const INBOX_ACCESS_RULE = `- Access: what people send to the person who made the app (orders, requests, messages, bookings, sign-ups) goes in a NEW table with access "inbox": in the app each signed-in person sees only their own rows (like "owner"), and the person who made the app reads all of them in the VibeBuild dashboard, never inside the app. Everything before the send works for a visitor who is not signed in: the menu, products, times and the form itself show to everyone who opens the link; sign-in is asked for only when they press send, and what they typed is kept through it. Never open the app on a sign-in screen. NEVER build an "all orders" or "all requests" screen: the app cannot show other people's rows. NEVER say the maker was notified, will reply or will deliver anything: say only that what was sent can be seen by the person who made the app. Next to the button that sends something into an inbox table, show exactly this notice: "${INBOX_SEND_NOTICE}" Any other record (settings, drafts, saved items) uses "owner". NEVER use "authenticated" or "public_read" for entries people send in. An inbox table may not have columns for passwords, card numbers, government id numbers or health records: ask only for what the request needs.`;

export const NO_INBOX_PROBLEM = 'the request needs the person who made the app to read what other people send, but no table uses access "inbox". Put what people send (orders, requests, messages) in a new table with access "inbox"; do not build a screen in the app that lists everyone\'s entries';
export const NOTICE_MISSING_PROBLEM = `the app has a table with access "inbox" but never shows the notice next to the button that sends into it. Show exactly: "${INBOX_SEND_NOTICE}"`;
