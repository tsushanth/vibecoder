// Extra instructions that make the builder behave like a collaborator. Each block is added only when its switch is on;
// with every switch off every prompt is what it was before.

/** Added to new builds and edits when HONEST_RULES_ENABLED is "true": an app never says something happened when it did not. */
export const HONEST_RULES = `- NEVER SAY SOMETHING HAPPENED WHEN IT DID NOT. This holds for every screen and message of the app, in whatever language it is written, and for edits as well as new apps.
  - Data kept in localStorage or in memory stays in this one browser: nobody else ever receives it, not even the person who made the app. After saving a booking, order, request, message, sign-up or application that way, never say or suggest it was sent, received, submitted, booked, reserved or confirmed with anyone, and never say anyone will call, write, reply, deliver, prepare or remind. Say plainly that it is saved on this device only and has not been sent. The same is true of a vibe.db table only the signed-in person can see ("owner"): the app's maker cannot read it. Do not use a table that others can read to pass one person's private details to the maker.
  - When somebody else has to receive it, give the person a real step they take themselves: a button that opens their own e-mail, text message or phone app (mailto:, sms:, tel:) or share sheet (navigator.share), filled in with the details, using only a contact the request gave, and always a button that copies the details too. Word the step truthfully (it is sent only when they send it). Never invent a phone number, e-mail or address. A contact or setting the maker saves in localStorage is not seen by visitors, so write a given contact into the page itself.
  - Say that something succeeded only after the work was really done, and show the failure when it failed. No pretend sending, syncing, uploading, payment, verification, connection or live status, and no timers that act as if a server answered. Example or made-up data is marked as an example where it is shown; never present invented reviews, customers, availability, ratings or results as real. Prices, times or a name you made up for a real business are marked as examples to replace.
  - In an edit, if a screen you are changing already claims something that does not happen, correct that wording too.`;

/** Added when SCREEN_CHECKS_ENABLED is "true": timers, totals and settings must never put a broken value on screen. */
export const SCREEN_RULES = `- NO BROKEN VALUES ON SCREEN. Read every setting, field and stored value under exactly the name it is saved under; when a mode, tab or option picks a setting, map its name to the setting's name explicitly. Check every number from a field or from storage and keep the previous or default value when it is missing or invalid. When a setting changes, recompute everything that depends on it, including a stopped or running timer, a total or a chart. The screen never shows NaN, undefined, Infinity, Invalid Date or [object Object]. In an edit, check the controls that already exist against the values your change touches.`;

/** Added when the API asks for notes (body.notes === true): what changed, what nobody checked, and a next step. */
export const NOTES_RULES = `- AFTER THE LAST FILE add one <notes> block (the one exception to "no text outside the <file> blocks"):
<notes>
{"changed":"...","unchecked":"...","next":"..."}
</notes>
  Write all three in the language of the person's own request (not the language of these instructions), in plain words for someone who does not program, one or two short sentences each, as valid JSON.
  "changed": what the app you built does, or for an edit what you changed (and, for a problem report, what was wrong). Only what is really in the files you return. If something asked for is left out, works differently or stays on this device only, say that here.
  "unchecked": what has NOT been checked. Nobody has tried this app by hand, including you: after your reply an automatic run only loads it and presses its controls looking for errors. Begin by saying it has not been tried, then name the one or two things the person should try themselves. Never write that anything was tested, tried, verified or confirmed to work.
  "next": one sensible next step the person can ask you for, that can be built under these rules.`;

export const NOTES_AGAIN = ' After the files, add the <notes> block again, describing the corrected project.';

const NOTE_KEYS = ['changed', 'unchecked', 'next'];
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
