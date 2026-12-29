// Extra instructions that make the builder behave like a collaborator. Each block is added only when its switch is on;
// with every switch off every prompt is what it was before.

/** Added to new builds and edits when HONEST_RULES_ENABLED is "true": an app never says something happened when it did not. */
export const HONEST_RULES = `- NEVER SAY SOMETHING HAPPENED WHEN IT DID NOT. This holds for every screen and message of the app, in whatever language it is written, and for edits as well as new apps.
  - Data kept in localStorage or in memory stays in this one browser: nobody else ever receives it, not even the person who made the app. After saving a booking, order, request, message, sign-up or application that way, never say or suggest it was sent, received, submitted, booked, reserved or confirmed with anyone, and never say anyone will call, write, reply, deliver, prepare or remind. Say plainly that it is saved on this device only and has not been sent. The same is true of a vibe.db table only the signed-in person can see ("owner"): the app's maker cannot read it. Do not use a table that others can read to pass one person's private details to the maker.
  - When somebody else has to receive it, give the person a real step they take themselves: a button that opens their own e-mail, text message or phone app (mailto:, sms:, tel:) or share sheet (navigator.share), filled in with the details, using only a contact the request gave, and always a button that copies the details too. Word the step truthfully (it is sent only when they send it). Never invent a phone number, e-mail or address. A contact or setting the maker saves in localStorage is not seen by visitors, so write a given contact into the page itself.
  - Say that something succeeded only after the work was really done, and show the failure when it failed. No pretend sending, syncing, uploading, payment, verification, connection or live status, and no timers that act as if a server answered. Example or made-up data is marked as an example where it is shown; never present invented reviews, customers, availability, ratings or results as real. Prices, times or a name you made up for a real business are marked as examples to replace.
  - In an edit, if a screen you are changing already claims something that does not happen, correct that wording too.`;

/** The same rules for a build where the "inbox" access level is on: one sentence about who can read a table is replaced (lib/inbox.js). */
export const HONEST_RULES_INBOX = HONEST_RULES.replace(
    "the app's maker cannot read it.",
    'the app\'s maker cannot read it. A table with access "inbox" is different (and so is one with access "submit", which customers send to without signing in): its rows can be read by the person who made the app, in the VibeBuild dashboard and nowhere else, so say that plainly (the person who made this app can see it), and still never say anyone was notified, will reply or will deliver anything.',
);

/** Added when SCREEN_CHECKS_ENABLED is "true": timers, totals and settings must never put a broken value on screen. */
export const SCREEN_RULES = `- NO BROKEN VALUES ON SCREEN. Read every setting, field and stored value under exactly the name it is saved under; when a mode, tab or option picks a setting, map its name to the setting's name explicitly. Check every number from a field or from storage and keep the previous or default value when it is missing or invalid. When a setting changes, recompute everything that depends on it, including a stopped or running timer, a total or a chart. The screen never shows NaN, undefined, Infinity, Invalid Date or [object Object]. In an edit, check the controls that already exist against the values your change touches.`;

/** Added when the API asks for notes (body.notes === true): what changed, what nobody checked, and a next step. */
export const NOTES_RULES = `- AFTER THE LAST FILE add one <notes> block (the one exception to "no text outside the <file> blocks"):
<notes>
{"language":"...","changed":"...","unchecked":"...","next":"..."}
</notes>
  "language": the name of the language the person's own request (the quoted words) is written in. Write the other three in that language and no other (an English request gets English), in plain words for someone who does not program, one or two short sentences each, as valid JSON. Never use the words the platform uses inside: no table, guest, inbox, owner, public_read, maker_write, access level, schema, database, row, column, vibe.db, vibe.ai, SDK, proxy, API, localStorage or file names. Say what people see instead ("everyone with the link sees the votes", "only you can see the orders", "saved on this phone only").
  "changed": what the app you built does, or for an edit what you changed (and, for a problem report, what was wrong). Only what is really in the files you return. If something asked for is left out, works differently or stays on this device only, say that here.
  "unchecked": what has NOT been checked. No person has tried this app yet (do not write "including you" or address yourself). After your reply an automatic run loads it, presses its controls looking for errors and may try its main action in a test browser; what that run found is added in front of your words, so do not describe any checks yourself. Name the one or two things the person should try themselves (on their own phone, with real people). Never write that anything was tested, tried, verified or confirmed to work.
  "next": one sensible next step the person can ask you for, that can be built under these rules.`;

/** Added after NOTES_RULES for a change to an app that already exists. */
export const NOTES_EDIT_RULE = `  This is a change to an app the person already has: "changed" names only what you changed this time (and, for a problem report, what was wrong). Do not describe the whole app and never say you built it.`;

export const NOTES_AGAIN = ' After the files, add the <notes> block again. Describe the project against what the person had before this request (nothing, for a new app): they never saw your earlier draft, so do not mention these checks or what you repaired because of them.';

const NOTE_KEYS = ['changed', 'unchecked', 'next', 'assumed']; // assumed: only with bestDefault (BEST_DEFAULT_RULES); logged by the API, not shown on its own
const NOTE_MAX = 400;

/** Model text shown to the person: one line, no control characters, no links, bounded. */
export function cleanText(v, max) {
    if (typeof v !== 'string') return '';
    const s = v.replace(/https?:\/\/\S+/gi, '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
    const chars = Array.from(s);
    return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}\u2026`;
}

/** A block like <name>{json}</name> written outside the app's files, or null. */
export function jsonBlock(text, name) {
    const outside = String(text || '').replace(/<file\s+path="[^"]*"\s*>[\s\S]*?(<\/file>|$)/g, ' ');
    const at = outside.search(new RegExp(`<${name}>`, 'i'));
    if (at === -1) return null;
    const body = outside.slice(at + name.length + 2).split(new RegExp(`</${name}>`, 'i'))[0];
    const from = body.indexOf('{');
    const to = body.lastIndexOf('}');
    if (from === -1 || to <= from) return null;
    try { return JSON.parse(body.slice(from, to + 1)); } catch { return null; }
}

/** { changed, unchecked, next } (those present) from a reply, or null. */
export function parseNotes(text) {
    const raw = jsonBlock(text, 'notes');
    const notes = Object.fromEntries(NOTE_KEYS.map((k) => [k, cleanText(raw?.[k], NOTE_MAX)]).filter(([, v]) => v));
    return Object.keys(notes).length ? notes : null;
}

/** Added when the API says the client can show a reply that is not an app (body.answer === true). */
export const ANSWER_RULES = `- ANSWER OR BUILD. Decide this before anything else, including any rule above about asking or building. When the message does not ask for something to be made or changed (a greeting, thanks, a question about what you can do, how something works or publishing, or a request for advice), build nothing: reply with ONLY this block, with no files and no other text:
<reply>
{"text":"..."}
</reply>
  A request to make or change something is NOT this case, however short it is or even when it is phrased as a question ("snake game", "can you make me a todo app?", "can you add dark mode?"): build it. A question that asks to be told something ("how do I share this?", "does this work offline?", "why is it saved only here?") is answered in words, not turned into a change, even when you could add a feature about it. Only when you cannot tell which it is, build.
  "text": the answer in the language of the person's message, 2 to 6 short sentences in plain words, as valid JSON. Answer what was asked and end by inviting them to say what to build or change. You have not built, changed, checked or looked anything up: never say you did, and you cannot browse the web. About VibeBuild use only these facts, and say you are not sure about anything else:
  - It makes web apps from a description, usually in about a minute, with a preview. Changes are made by describing them, and earlier versions can be restored.
  - A finished app can be published to its own web link, and sharing it means sending people that link. The Android app can also export an APK file to install on Android. It does not make iPhone apps, does not make the app bundle Google Play asks for, and does not submit anything to an app store.
  - It is free at the moment, within daily fair-use limits.
  - An app runs in a browser while it is open. It can offer sign-in by an e-mailed link and saved data where needed, and card payments only through the maker's own Stripe account. It cannot control the phone or other devices or keep working while closed.`;

export const REPLY_MAX = 1200;

/** The text of a <reply> block written without any app file, or null. */
export function parseReply(text) {
    if (/<file\s+path="/i.test(String(text || ''))) return null;
    const raw = jsonBlock(text, 'reply');
    return cleanText(raw?.text, REPLY_MAX) || null;
}

/** Added to changes when the API says it can pass on that nothing needed changing (body.nochange === true). */
export const NOCHANGE_RULES = `- NOTHING TO CHANGE. Sometimes what the person asks for is already true of the CURRENT FILES: the thing they ask you to add is already there and works, or a value already is what they ask for. Then do not rewrite or restyle anything and never send files back as they were. Reply with ONLY this block (also an exception to returning files): no files, no <notes> block in its place or beside it, no other text:
<nochange>
{"text":"..."}
</nochange>
  "text": in the language of the person's own words, 1 to 3 short plain sentences saying what is already there, where to find it, and that nothing was changed. You have not run or tried the app: never say you did. Use this only after finding it in the code. If it is missing, only partly there or broken, make the change instead. It is never the answer to a problem report, and never to a request you cannot or will not carry out.`;

export const NOCHANGE_AGAIN = 'You returned no files. If what was asked is already true of the current files, reply with ONLY the <nochange> block described above. Otherwise return the changed files, followed by the <notes> block if you were asked for one.';

/**
 * null: no <nochange> block, or files came with it. Otherwise the block's words, which may be empty. Models do not keep to the
 * JSON shape asked for, so another key or plain words inside the block are read too.
 */
export function parseNoChange(text) {
    const reply = String(text || '');
    if (/<file\s+path="/i.test(reply)) return null;
    const block = /<nochange>([\s\S]*?)(?:<\/nochange>|$)/i.exec(reply);
    if (!block) return null;
    const json = jsonBlock(reply, 'nochange');
    const said = json ? json.text ?? json.reason ?? json.message : /^\s*\{/.test(block[1]) ? '' : block[1];
    return cleanText(said, REPLY_MAX);
}

/** A reply that is only notes: the model wrote about the change and returned nothing, so it is worth asking once what it meant. */
export const onlyNotes = (text) => !/<file\b/i.test(String(text || '')) && jsonBlock(text, 'notes') !== null;

/** Added to changes when DIAGNOSE_EDITS_ENABLED is "true": a problem report is diagnosed before anything is changed. */
export const DIAGNOSE_RULES = `- WHEN THE PERSON REPORTS A PROBLEM ("fix it", "it doesn't work", something broken, missing or wrong), diagnose before you change anything: follow each control and screen in the current files to the code that handles it, compare the names values are saved and read under, and find the actual cause. Fix causes only: no redesign, no new features, no change you cannot tie to a defect or to what the person described. If you are asked for notes, "changed" says what was wrong and what you changed to fix it; if you found no defect, say that plainly and never present a cosmetic change as a fix. You did not see what happened to the person: unless their words or an automatic run above show the failure, say what you fixed MAY be their problem, never that it was, and ask them to say what they pressed and saw if it still happens.`;

/** With a client that can show a reply: a vague complaint with no findable cause gets a question back, not an invented fix. */
export const DIAGNOSE_ASK_RULE = `  If the report does not say what happens ("fix it", "it doesn't work"), change files only for a defect you can point to in the code that a person using the app would actually run into; a precaution, a rare edge case or a polish is not that. Without such a defect, change nothing: reply with only a <reply> block (as described above) saying that you read the code and found no clear fault, and asking what they pressed and what they saw.`;

/**
 * "Go ahead with the best default" (the API sends body.bestDefault === true while its BEST_DEFAULT_ENABLED switch is on): nothing is
 * asked before a build or change. Added to the project rules of new builds and changes; the API also stops asking for a question.
 */
export const BEST_DEFAULT_RULES = `- GO AHEAD WITH THE BEST DEFAULT. Never stop to ask the person anything before building: they are waiting for a result. When the request could mean more than one thing, or leaves out something that matters, build the most likely meaning now. When the request cannot be done as stated, build the closest real thing you can and say the limit in one line inside the app. If you are asked for a <notes> block, start "changed" with one short sentence saying what you assumed (for example "I took this to mean ..."), and put that same sentence in one more key, "assumed". Leave "assumed" out when you assumed nothing that matters.`;

/**
 * With bestDefault and notes, right after NOTES_RULES (29 Dec 2026: on luna the rule in the project rules alone was not followed; the
 * notes rules that come later describe "changed" as what the app does, and the model kept to those).
 */
export const BEST_DEFAULT_NOTES_RULE = `  "assumed" (this build went ahead without asking): one sentence in the same language, starting like "I took this to mean ...", that says what you decided yourself because the request did not say it: what kind of app or business it is, who it is for, or its main content. A short request such as "an app for my shop" or "a tracker" always leaves these to you. Begin "changed" with that same sentence. Leave "assumed" out only when the request already said all of them, and in a change, when the request said exactly what to change.`;

/** The project rules with BEST_DEFAULT_RULES added when the API asked for the best default (body.bestDefault === true). */
export const withBestDefault = (rules, on) => (on ? `${rules}\n${BEST_DEFAULT_RULES}` : rules);

/** With BEST_DEFAULT_RULES, in place of DIAGNOSE_ASK_RULE: a vague problem report gets the most likely fix, not a question back. */
export const BEST_DEFAULT_DIAGNOSE_RULE = `  If the report does not say what happens ("fix it", "it doesn't work"), do not ask what they pressed: find the fault a person using the app is most likely to run into, starting from the automatic run above, and fix it; in the notes say what you took the problem to be. Only when the code has no plausible fault at all, change nothing and reply with only a <reply> block (as described above) saying that you read the code and found no clear fault.`;

/** What an automatic run of the app as it is found, as leads for the change. */
export const diagnosisLeads = (problems) => (problems?.length
    ? `\n\nBefore this change, an automatic run of the app as it is (loading it and pressing its controls) found:\n- ${problems.slice(0, 3).join('\n- ')}\nIf the person reports a problem, start from these.`
    : '');
