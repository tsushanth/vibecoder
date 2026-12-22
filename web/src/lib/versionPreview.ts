// Checkpoints (parity item 5): look at an older version before restoring it. GET /api/projects/:id/versions/:sha/bundle returns that
// version's files (creator only); the page shows them in a sandboxed frame with no origin. Nothing is restored until the maker
// confirms. Error results carry a translation key, never server text.
const on = (v: string | undefined) => v === '1' || v === 'true';
export const VERSION_PREVIEW_UI: boolean = on(process.env.NEXT_PUBLIC_VERSION_PREVIEW_UI);

export type VersionPreviewErrorKey = 'parity.versions.error.signIn' | 'parity.versions.error.notFound' | 'parity.versions.error.unavailable';

export function versionPreviewErrorKey(status: number): VersionPreviewErrorKey {
  if (status === 401 || status === 403) return 'parity.versions.error.signIn';
  if (status === 404 || status === 400) return 'parity.versions.error.notFound';
  return 'parity.versions.error.unavailable';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{7,40}$/i;

export function versionBundlePath(projectId: string, sha: string): string {
  if (!UUID.test(projectId) || !SHA.test(sha)) throw new Error('bad id');
  return `/api/projects/${projectId}/versions/${sha}/bundle`;
}

type WithAuth = (h: Record<string, string>) => Promise<Record<string, string>>;
export async function fetchVersionBundle(
  { baseUrl, withAuth, fetchImpl = fetch }: { baseUrl: string; withAuth: WithAuth; fetchImpl?: typeof fetch },
  projectId: string,
  sha: string,
): Promise<{ ok: true; bundle: string } | { ok: false; errorKey: VersionPreviewErrorKey }> {
  let path: string;
  try { path = versionBundlePath(projectId, sha); } catch { return { ok: false, errorKey: 'parity.versions.error.notFound' }; }
  try {
    const r = await fetchImpl(`${baseUrl}${path}`, { headers: await withAuth({}) });
    if (!r.ok) return { ok: false, errorKey: versionPreviewErrorKey(r.status) };
    const body = (await r.json().catch(() => null)) as { bundle?: unknown } | null;
    return typeof body?.bundle === 'string' && body.bundle ? { ok: true, bundle: body.bundle } : { ok: false, errorKey: 'parity.versions.error.unavailable' };
  } catch {
    return { ok: false, errorKey: 'parity.versions.error.unavailable' };
  }
}
