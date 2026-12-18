// Publish sheet: the app's link and visibility line, and the pre-publish security findings from GET /api/projects/:id/security-check
// (contract vb610). Information only: nothing here blocks publishing, and any failure simply shows no security line.

export const FINDING_KINDS = ['public_admin', 'secret_in_code', 'anyone_can_delete'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
export type SecurityResult = { findings: FindingKind[] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The server's answer -> the distinct known finding kinds in a fixed order; null when it is not a completed check. Unknown kinds are dropped. */
export function parseSecurityCheck(body: unknown): SecurityResult | null {
  if (!isObj(body) || body.checked !== true || !Array.isArray(body.findings)) return null;
  const seen = new Set<string>();
  for (const f of body.findings) if (isObj(f) && typeof f.kind === 'string') seen.add(f.kind);
  return { findings: FINDING_KINDS.filter((k) => seen.has(k)) };
}

/** Translation key (under apps.publish) for one finding, in plain words. */
export const findingKey = (kind: FindingKind): string => `security.${kind}`;

/** The address an app will get for a subdomain, or null while the subdomain is not valid yet. */
export function appLinkFor(subdomain: string, suffix: string, valid: (s: string) => boolean): string | null {
  const s = subdomain.trim().toLowerCase();
  if (!s || !valid(s)) return null;
  return `https://${s}${suffix.startsWith('.') ? suffix : `.${suffix}`}`;
}

/** Translation key (under apps.publish) for the Explore part of the visibility line. */
export const exploreKey = (listed: boolean): string => (listed ? 'visibilityListed' : 'visibilityNotListed');

/** Fetches and parses the check; null on any error (the sheet then shows no security line). */
export async function loadSecurityCheck(get: (path: string) => Promise<unknown>, projectId: string): Promise<SecurityResult | null> {
  try {
    return parseSecurityCheck(await get(`/api/projects/${encodeURIComponent(projectId)}/security-check`));
  } catch {
    return null;
  }
}
