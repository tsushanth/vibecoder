// Android releases up to 2.7.7 preview a project's files as local files, which is not a safe place for code somebody else
// wrote. Those releases are given nobody else's files (a remix's included): they get the app's own https address, which
// they open in a plain web view.

import { ownPreviewNames } from './ownPreview.js';

/**
 * True for an Android release that must not be handed someone else's files. A release that previews files from an isolated
 * https origin says so with `x-preview-isolated: 1`.
 */
export const needsHostedPreview = (req) => req.headers?.['x-platform'] === 'android' && req.headers['x-preview-isolated'] !== '1';

/** The first of the given addresses that is an https one, else null. */
export function hostedPreviewUrl(...addresses) {
    return addresses.find((a) => {
        try { return new URL(a).protocol === 'https:'; } catch { return false; }
    }) || null;
}

/**
 * Android releases up to 2.7.7 preview a saved project by asking to publish a preview, and then label that address "Deployed".
 * Given the preview address with the project, they open it directly and the label does not appear. Only the project's own
 * preview names are handed on. Off unless ANDROID_PREVIEW_ADDRESS_ENABLED is exactly "true".
 */
export function legacyPreviewAddress(project, env = process.env) {
    if (env.ANDROID_PREVIEW_ADDRESS_ENABLED !== 'true') return null;
    if (project.published_url) return hostedPreviewUrl(project.published_url);
    const own = ownPreviewNames(project.id).map((n) => `https://${n}.vibebuild.cc`);
    return own.includes(project.preview_url) ? project.preview_url : null;
}
