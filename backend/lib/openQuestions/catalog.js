// Open questions: what a new build decided with a default because the request did not say, asked AFTER the build starts instead
// of before it (feature "questions that don't stop the build"). One catalogue, used by the build worker (which questions exist, what
// each default builds) and the API (texts, and the change that folds an answer in).
//
// THIS FILE IS COPIED VERBATIM to worker/lib/vendor/openQuestionsCatalog.js (a test compares the two). Edit it here, then copy it.
//
// Each question:
//   id          stable wire id, "<kind>.<name>"
//   kind        the kind of app it belongs to (the build model is told the kinds and picks the questions that apply)
//   applies     English, for the build model: when this question is open
//   recommended the option id the build uses at once (the default)
//   options     [{ id, build (English rule for the build, recommended option only), fold (English change instruction, other options) }]
//   free        null, or { fold: (text) => English change instruction, check?: (text) => normalized text or null }
//   en          English texts: question, per option [label, what the person gets], free-text hint
// Texts for other languages are in ./texts/<lang>.json (same shape as `en`).

const SAMPLE_WHATSAPP = '12025550123';
const SAMPLE_WHATSAPP_SHOWN = '+1 202 555 0123';

/** International digits of the first phone-like number in the text (8 to 15 digits), or null. A leading 00 is read as +. */
export function findPhone(text) {
    const re = /(?:\+|\b00)?\d[\d\s().-]{6,20}\d/g;
    for (const m of String(text ?? '').matchAll(re)) {
        let d = m[0].replace(/\D/g, '');
        if (m[0].startsWith('00')) d = d.slice(2);
        if (d.length >= 8 && d.length <= 15 && !/^(19|20)\d{2}$/.test(d)) return d;
    }
    return null;
}

const quoted = (text) => JSON.stringify(String(text));
const NOTICE = 'the maker-only reminder block between <!-- vibe-sample-notice --> and <!-- /vibe-sample-notice --> in index.html';

export const QUESTIONS = Object.freeze([
    // ---------------------------------------------------------------- shops and menus
    {
        id: 'shop.whatsapp_number', kind: 'shop', applies: 'orders are sent to the shop by WhatsApp and the request gives no WhatsApp number',
        recommended: 'sample',
        options: [
            { id: 'sample', build: `use the sample number ${SAMPLE_WHATSAPP} (the platform adds a reminder only the maker sees)` },
            { id: 'copy', fold: `Stop sending orders through WhatsApp: remove the WhatsApp link, the WHATSAPP_NUMBER and WHATSAPP_IS_SAMPLE constants and ${NOTICE}. Each order now ends with a "Copy order" button that copies a clear order text (each item, quantity, total, the customer's name and note), and the app says the customer sends it to the shop themselves.` },
        ],
        free: {
            check: (text) => findPhone(text),
            fold: (digits) => `The shop's real WhatsApp number is +${digits}. Set const WHATSAPP_NUMBER = '${digits}'; and keep building every order link from it, set WHATSAPP_IS_SAMPLE to false (or remove it), and remove ${NOTICE}. Change nothing else.`,
        },
        en: {
            question: 'What WhatsApp number should orders go to?',
            options: { sample: ['Use a sample number for now', `Orders go to a sample number (${SAMPLE_WHATSAPP_SHOWN}) until you add yours. Only you see a reminder.`], copy: ['Customers copy their order', 'No WhatsApp link: customers copy the order text and send it to you themselves.'] },
            free: 'Type your number with the country code',
        },
    },
    {
        id: 'shop.products', kind: 'shop', applies: 'the request does not say what is sold',
        recommended: 'sample',
        options: [{ id: 'sample', build: 'a few fitting example products with example prices, marked as examples to replace' }],
        free: { fold: (text) => `The shop sells: ${quoted(text)}. Replace the example products with these (names, short descriptions, prices if given; otherwise keep example prices marked as examples). Keep the ordering flow as it is.` },
        en: {
            question: 'What do you sell?',
            options: { sample: ['Keep the sample products', 'The shop shows example products until you tell me yours.'] },
            free: 'Describe your products (and prices)',
        },
    },
    // ---------------------------------------------------------------- polls and team apps
    {
        id: 'poll.voter_identity', kind: 'poll', applies: 'several people vote or add entries together and the request does not say whether they sign in',
        recommended: 'name',
        options: [
            { id: 'name', build: 'people just type their name (no sign-in); say in the app that anyone with the link can add things or vote under any name' },
            { id: 'signin', fold: 'People now sign in with an emailed code (vibe.auth) before they vote or add anything, and each signed-in person has one vote. Show who is signed in, keep everything people see shared as it is, and remove the typed-name field.' },
        ],
        free: null,
        en: {
            question: 'How should people say who they are?',
            options: { name: ['Just type a name', 'Fast for everyone. Anyone with the link can add things or vote under any name.'], signin: ['Sign in with an emailed code', 'Everyone signs in, so nobody can add or vote as someone else. Everyone needs an email address.'] },
            free: null,
        },
    },
    {
        id: 'poll.choices', kind: 'poll', applies: 'a poll or vote whose choices the request does not list',
        recommended: 'maker',
        options: [
            { id: 'maker', build: 'the choices are written into the code as fitting example choices, marked as examples to replace' },
            { id: 'anyone', fold: 'Let every voter add a new choice to the poll. New choices are saved in the shared data so everyone sees them; keep the existing choices.' },
        ],
        free: { fold: (text) => `The choices people vote on are: ${quoted(text)}. Replace the example choices in the code with exactly these.` },
        en: {
            question: 'Who sets the choices people vote on?',
            options: { maker: ['You do (sample choices for now)', 'The app shows example choices until you tell me yours.'], anyone: ['Anyone can add a choice', 'Everyone with the link can add new choices.'] },
            free: 'Type the choices',
        },
    },
    // ---------------------------------------------------------------- bookings
    {
        id: 'booking.mode', kind: 'booking', applies: 'people book a time and the request does not say whether bookings are confirmed by the maker',
        recommended: 'request',
        options: [
            { id: 'request', build: 'a client sends a booking request; the maker sees the requests and confirms with the client themselves; say so in the app' },
            { id: 'instant', fold: 'Make bookings instant: a booked slot is taken at once and shown as taken to everyone (only the time is shown, never who booked it), so nobody else can pick it.' },
        ],
        free: null,
        en: {
            question: 'How should bookings work?',
            options: { request: ['Requests you confirm', 'Clients send a request, and you confirm it with them.'], instant: ['Instant booking', 'A slot is taken as soon as someone books it.'] },
            free: null,
        },
    },
    {
        id: 'booking.hours', kind: 'booking', applies: 'the request does not give the opening hours or bookable times',
        recommended: 'sample',
        options: [{ id: 'sample', build: 'example hours (Monday to Saturday, 9:00 to 18:00) written into the code, marked as example hours' }],
        free: { fold: (text) => `The bookable hours are: ${quoted(text)}. Replace the example hours in the code with these.` },
        en: {
            question: 'When can people book?',
            options: { sample: ['Sample hours for now', 'Monday to Saturday, 9:00 to 18:00, until you tell me your hours.'] },
            free: 'Type your hours',
        },
    },
    {
        id: 'booking.services', kind: 'booking', applies: 'the request does not list the services or appointment types',
        recommended: 'sample',
        options: [{ id: 'sample', build: 'a few fitting example services with example prices and durations, marked as examples' }],
        free: { fold: (text) => `The services offered are: ${quoted(text)}. Replace the example services with these (with prices and durations if given).` },
        en: {
            question: 'What can people book?',
            options: { sample: ['Keep the sample services', 'The app shows example services until you tell me yours.'] },
            free: 'List your services (and prices)',
        },
    },
    // ---------------------------------------------------------------- trackers and personal tools
    {
        id: 'tracker.storage', kind: 'tracker', applies: 'a personal tracker, journal or list for one person and the request does not say whether it needs an account',
        recommended: 'device',
        options: [
            { id: 'device', build: 'entries are saved on this device (localStorage), with no sign-in; say so in the app' },
            { id: 'account', fold: 'Save entries in the person\'s own account instead of only on this device: sign in with an emailed code (vibe.auth) and keep each person\'s entries in an owner-only table (vibe.db). Entries already saved on this device are copied into the account after the first sign-in.' },
        ],
        free: null,
        en: {
            question: 'Where should your entries be saved?',
            options: { device: ['On this device only', 'No sign-in. Your entries stay in this browser on this device.'], account: ['In your own account', 'Sign in with an emailed code and see your entries on any device.'] },
            free: null,
        },
    },
    // ---------------------------------------------------------------- games
    {
        id: 'game.scores', kind: 'game', applies: 'a game with scores and the request does not say whether players see each other\'s scores',
        recommended: 'device',
        options: [
            { id: 'device', build: 'the best scores are kept on this device only (localStorage)' },
            { id: 'shared', fold: 'Add a shared leaderboard: after a game the player types a name and the score is saved in shared data, and everyone with the link sees the top 10 scores. Keep the personal best on this device as well.' },
        ],
        free: null,
        en: {
            question: 'Should high scores be shared?',
            options: { device: ['Only on this device', 'Each player sees their own best scores.'], shared: ['A shared leaderboard', 'Players type a name and everyone sees the top scores.'] },
            free: null,
        },
    },
    {
        id: 'game.difficulty', kind: 'game', applies: 'a game and the request does not say how hard it is',
        recommended: 'ramp',
        options: [
            { id: 'ramp', build: 'it starts easy and slowly gets harder' },
            { id: 'levels', fold: 'Let the player choose a difficulty before each game (easy, normal, hard), changing the speed or the challenge accordingly. Remember the last choice on this device.' },
        ],
        free: null,
        en: {
            question: 'How hard should it be?',
            options: { ramp: ['Starts easy, gets harder', 'Everyone can start, and it gets harder as you go.'], levels: ['Choose a level', 'Players pick easy, normal or hard before each game.'] },
            free: null,
        },
    },
    // ---------------------------------------------------------------- AI assistants
    {
        id: 'ai.access', kind: 'ai', applies: 'an assistant or tool that writes replies with AI (vibe.ai) and the request does not say who may use it',
        recommended: 'anyone',
        options: [
            { id: 'anyone', build: 'anyone with the link can use it without signing in' },
            { id: 'signin', fold: 'Only signed-in people can use the AI part: ask for sign-in with an emailed code (vibe.auth) before the first question, and show the rest of the app as it is.' },
        ],
        free: null,
        en: {
            question: 'Who can use the assistant?',
            options: { anyone: ['Anyone with the link', 'No sign-in needed.'], signin: ['Only people who sign in', 'People sign in with an emailed code first.'] },
            free: null,
        },
    },
    {
        id: 'ai.focus', kind: 'ai', applies: 'an AI assistant whose subject, audience or tone the request leaves open',
        recommended: 'general',
        options: [{ id: 'general', build: 'a friendly, simple tone and the subject the request names, nothing narrower' }],
        free: { fold: (text) => `Focus the assistant on this: ${quoted(text)}. Adjust its instructions (the system text sent with vibe.ai), its welcome text and its example questions to match.` },
        en: {
            question: 'What should the assistant focus on?',
            options: { general: ['Keep it general', 'Friendly and simple, on the subject you asked for.'] },
            free: 'Describe the topic, audience or tone',
        },
    },
    // ---------------------------------------------------------------- business tools
    {
        id: 'business.users', kind: 'business', applies: 'a tool for running a business or a team (inventory, clients, invoices, tasks) and the request does not say who uses it',
        recommended: 'me',
        options: [
            { id: 'me', build: 'it is for one person: data is saved on this device (or in their own account if the request asks for an account)' },
            { id: 'team', fold: 'Make it a team tool: each person signs in with an emailed code (vibe.auth) and everyone who is signed in sees and edits the same shared data. Show who added or last changed each entry.' },
        ],
        free: null,
        en: {
            question: 'Who will use it?',
            options: { me: ['Just you', 'Your data stays with you.'], team: ['You and your team', 'Each person signs in and everyone sees the same data.'] },
            free: null,
        },
    },
    {
        id: 'business.currency', kind: 'business', applies: 'the app shows money and the request does not name the currency',
        recommended: 'keep',
        options: [{ id: 'keep', build: 'the currency of the country the request\'s language suggests (US dollars for English)' }],
        free: { fold: (text) => `Show every amount in this currency: ${quoted(text)} (symbol and format as usual for it).` },
        en: {
            question: 'Which currency should it use?',
            options: { keep: ['Keep the currency shown now', 'You can change it any time.'] },
            free: 'Type a currency',
        },
    },
    // ---------------------------------------------------------------- sites and pages
    {
        id: 'site.contact', kind: 'site', applies: 'a website or page for a person or business with a way to get in touch, and the request gives no contact details',
        recommended: 'sample',
        options: [
            { id: 'sample', build: 'a contact section with an example email address, marked as an example to replace' },
            { id: 'form', fold: 'Replace the contact details with a short message form (name, how to reach them, message). Messages are saved so only the maker can read them, and the visitor sees a plain "Sent" confirmation.' },
        ],
        free: { fold: (text) => `The contact details are: ${quoted(text)}. Replace the example contact details with these (an email gets a mailto: link, a phone a tel: link).` },
        en: {
            question: 'How should visitors reach you?',
            options: { sample: ['A sample email for now', 'The page shows an example address until you add yours.'], form: ['A message form', 'Visitors send a message only you can read.'] },
            free: 'Type your email or phone',
        },
    },
    {
        id: 'app.name', kind: 'any', applies: 'the app is for a named business, shop, person or brand and the request does not give the name',
        recommended: 'keep',
        options: [{ id: 'keep', build: 'a short fitting made-up name' }],
        free: { fold: (text) => `The name is ${quoted(text)}. Use it everywhere the made-up name appears (title, header, messages).` },
        en: {
            question: 'What is it called?',
            options: { keep: ['Keep the name I picked', 'You can rename it any time.'] },
            free: 'Type the name',
        },
    },
]);

export const BY_ID = Object.freeze(Object.fromEntries(QUESTIONS.map((q) => [q.id, q])));
export const MAX_OPEN = 3;
export const FREE_MAX_CHARS = 300;

/** The question's option with this id, or null. */
export const optionOf = (q, optionId) => q?.options.find((o) => o.id === optionId) || null;

/**
 * The change that folds an answer in, or a refusal.
 * answer: { option } or { text }. Returns { keep: true } for the default, { prompt } for a change, or { error } for an answer that is not usable.
 */
export function foldAnswer(id, answer) {
    const q = BY_ID[id];
    if (!q) return { error: 'unknown_question' };
    if (answer && typeof answer.option === 'string') {
        const o = optionOf(q, answer.option);
        if (!o) return { error: 'unknown_option' };
        if (o.id === q.recommended) return { keep: true };
        return { prompt: o.fold };
    }
    const raw = typeof answer?.text === 'string' ? answer.text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, FREE_MAX_CHARS) : '';
    if (!raw) return { error: 'empty_answer' };
    if (!q.free) return { error: 'no_free_text' };
    const value = q.free.check ? q.free.check(raw) : raw;
    if (!value) return { error: 'not_usable' };
    return { prompt: q.free.fold(value) };
}
