// Publish sheet: the app's link and visibility line, and the pre-publish security findings from GET /api/projects/:id/security-check
// (contract vb610, scan v2 with SECURITY_SCAN_ENABLED). Information only: nothing here blocks publishing. A failure says the check could
// not run; "No security findings" appears only for a completed scan that found nothing. Serious findings carry a one-tap "Fix it".

export const FINDING_KINDS = ['public_admin', 'page_password', 'secret_in_code', 'anyone_can_delete', 'anyone_can_write', 'payment_from_url', 'open_guest_writes'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
export type Severity = 'serious' | 'warning';
/** One line of the security block. fixWords: the server's fixed change request for a serious finding (scan v2), sent by "Fix it". */
export type Finding = { kind: FindingKind; severity: Severity; fixWords: string | null };
export type SecurityResult = { findings: Finding[] };
/** What the sheet shows: undefined while loading, 'failed' when the check could not run (never shown as clean), else the result. */
export type SecurityState = SecurityResult | 'failed' | undefined;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const MAX_FIX = 2000; // the change box's limit on the server

/**
 * The server's answer -> distinct known findings, serious first, then in a fixed order; null when it is not a completed check, or when
 * every finding is of a kind this page does not know (so a newer scan is never shown as "No security findings").
 * A server before scan v2 sends no severity: those findings count as serious, without a fix.
 */
export function parseSecurityCheck(body: unknown): SecurityResult | null {
  if (!isObj(body) || body.checked !== true || !Array.isArray(body.findings)) return null;
  const byKind = new Map<FindingKind, Finding>();
  for (const f of body.findings) {
    if (!isObj(f) || typeof f.kind !== 'string' || !(FINDING_KINDS as readonly string[]).includes(f.kind)) continue;
    const kind = f.kind as FindingKind;
    if (byKind.has(kind)) continue;
    const severity: Severity = f.severity === 'warning' ? 'warning' : 'serious';
    const words = isObj(f.fix) && typeof f.fix.words === 'string' ? f.fix.words.trim() : '';
    const fixWords = severity === 'serious' && words.startsWith('Security fix:') && words.length <= MAX_FIX ? words : null;
    byKind.set(kind, { kind, severity, fixWords });
  }
  if (body.findings.length > 0 && byKind.size === 0) return null;
  const rank = (f: Finding) => (f.severity === 'serious' ? 0 : 1) * 100 + FINDING_KINDS.indexOf(f.kind);
  return { findings: [...byKind.values()].sort((a, b) => rank(a) - rank(b)) };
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

/** Fetches and parses the check: 'failed' on any error or an answer that is not a completed check (the sheet says the check could not run). */
export async function loadSecurityCheck(get: (path: string) => Promise<unknown>, projectId: string): Promise<SecurityResult | 'failed'> {
  try {
    return parseSecurityCheck(await get(`/api/projects/${encodeURIComponent(projectId)}/security-check`)) ?? 'failed';
  } catch {
    return 'failed';
  }
}
