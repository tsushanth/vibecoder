// Measured events as one JSON line each (to the log and, like the outcome line, to the outcome file): a name and counts or codes,
// never what a person wrote and never anything from a project.
import fs from 'node:fs';

export function makeEventLogger({ file = process.env.OUTCOME_LOG, write = (s) => console.log(s) } = {}) {
    return function logEvent(event, fields = {}) {
        const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v === null || ['number', 'boolean', 'string'].includes(typeof v)));
        const line = JSON.stringify({ ts: new Date().toISOString(), event, ...clean });
        write(line);
        if (file) { try { fs.appendFileSync(file, line + '\n'); } catch { /* logging must never break a build */ } }
        return line;
    };
}
