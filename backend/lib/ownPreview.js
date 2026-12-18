// A project's own preview addresses. The builds put a new project on one of two names made from its id, and the Android app
// (2.7.6 and earlier) previews a saved project by asking the publish route to deploy it to the first of them. Every other
// preview- or prev- name stays reserved (services/reservedSubdomains.js).

/** The name the Android app asks for. */
export const ownPreviewName = (projectId) => `preview-${String(projectId).slice(0, 12)}`;

export const PROJECT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Both preview names made from a project's id (the build callback's, then the one above). None for anything but a whole id. */
export const ownPreviewNames = (projectId) => (typeof projectId === 'string' && PROJECT_UUID.test(projectId) ? [`prev-${projectId.slice(0, 8)}`, ownPreviewName(projectId)] : []);

const subdomainOf = (url) => /^https:\/\/([a-z0-9-]+)\./.exec(String(url || ''))?.[1] || null;

/**
 * Where a preview of this project goes: the preview site it already has, if that address is one of its own two names (so no
 * second site appears that deleting the project would miss), otherwise the name asked for.
 */
export function ownPreviewTarget(projectId, previewUrl) {
    const stored = subdomainOf(previewUrl);
    return stored === `prev-${String(projectId).slice(0, 8)}` ? stored : ownPreviewName(projectId);
}
