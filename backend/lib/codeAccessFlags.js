// Switches for the code view and ZIP download. Both default OFF; with both off nothing in this area is reachable and the API answers
// exactly as it did before (the routes call next('route') and fall through to the old 404).
//
//   CODE_VIEW_ENABLED=1   read-only code view + ZIP download of a project's current files, for the project's creator
//   CODE_VIEW_PUBLIC=1    also for anyone, on a project the creator has listed publicly (needs CODE_VIEW_ENABLED too)
//
// The web has a matching build-time switch (NEXT_PUBLIC_CODE_VIEW); the server is the gate, the web switch only hides the buttons.
const ON = new Set(['1', 'true', 'on', 'yes']);
const isOn = (v) => v !== undefined && v !== null && ON.has(String(v).trim().toLowerCase());

export function codeAccessFlags(env = process.env) {
    const codeView = isOn(env.CODE_VIEW_ENABLED);
    return { codeView, publicRead: codeView && isOn(env.CODE_VIEW_PUBLIC) };
}
