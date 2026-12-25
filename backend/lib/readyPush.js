// The "your app finished building" notice (owner-approved wording, 2026-12-25). Plain text: no "!" and no emoji.
const MAX_NAME = 40;

/** The app's name for the notice: its own title, else the start of the prompt; shortened to MAX_NAME characters. */
export function readyAppName(title, prompt) {
    const raw = (typeof title === 'string' && title.trim()) || (typeof prompt === 'string' && prompt.trim()) || '';
    const one = raw.replace(/\s+/g, ' ');
    return one.length > MAX_NAME ? `${one.slice(0, MAX_NAME - 1).trimEnd()}…` : one;
}

/** { title, body } for the ready notice. [overrideBody] keeps an already approved body (the auto-answer notice). */
export function readyPushText(name, overrideBody) {
    const title = 'Your app is ready';
    if (overrideBody) return { title, body: overrideBody };
    // No name at all (never expected: every build has a prompt): the approved title alone, no invented body.
    return { title, body: name ? `"${name}" finished building. Tap to open it.` : '' };
}
