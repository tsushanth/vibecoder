// What the creator is told, in the build result, about what the finished app does not do (data stays on this phone, no push, no email to
// other people, only your own entries are shown, everything posted is public). The worker writes the codes and the text (the same words the
// app itself shows, in the language of the request); this keeps only known codes and short plain text, so nothing else can ride along.
export const NOTE_CODES = ['device', 'push', 'messaging', 'public', 'ownonly'];
const MAX_NOTES = 5;
const MAX_TEXT = 300;

export function cleanNotes(notes) {
    if (!Array.isArray(notes)) return [];
    const seen = new Set();
    const out = [];
    for (const n of notes) {
        if (out.length >= MAX_NOTES) break;
        if (!n || typeof n !== 'object' || typeof n.code !== 'string' || typeof n.text !== 'string') continue;
        if (!NOTE_CODES.includes(n.code) || seen.has(n.code)) continue;
        const text = n.text.replace(/<[^>]*>/g, '').replace(/[<>]/g, '').trim().slice(0, MAX_TEXT);
        if (!text) continue;
        seen.add(n.code);
        out.push({ code: n.code, text });
    }
    return out;
}

/** `{ notes }` to spread into a result event, or `{}` when there is nothing to say. */
export function resultNotes(notes) {
    const clean = cleanNotes(notes);
    return clean.length ? { notes: clean } : {};
}
