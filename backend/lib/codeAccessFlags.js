// Switches for the code-access features. All default OFF; with all of them off nothing in this area is reachable and the API answers
// exactly as it did before (the routes call next() and fall through to the old 404).
//
//   CODE_VIEW_ENABLED=1          read-only code view + ZIP download of a project (current version, or one saved version)
//   GITHUB_EXPORT_UI_ENABLED=1   the web "Send to GitHub" panel; also makes POST /api/github/export prove the caller's identity
//   PROJECT_IMPORT_ENABLED=1     create a project from a static-site ZIP or pasted HTML
//
// The web has matching build-time switches (NEXT_PUBLIC_CODE_VIEW, NEXT_PUBLIC_GITHUB_EXPORT_UI, NEXT_PUBLIC_PROJECT_IMPORT); the
// server is the gate, the web switch only hides the buttons.
const ON = new Set(['1', 'true', 'on', 'yes']);
const isOn = (v) => v !== undefined && v !== null && ON.has(String(v).trim().toLowerCase());

export function codeAccessFlags(env = process.env) {
    return {
        codeView: isOn(env.CODE_VIEW_ENABLED),
        githubExportUi: isOn(env.GITHUB_EXPORT_UI_ENABLED),
        projectImport: isOn(env.PROJECT_IMPORT_ENABLED),
    };
}
