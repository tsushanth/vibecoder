// "29 of 30 builds left today" on the create screen, from GET /api/me/build-limits (contract vb610). The line hides quietly when the
// answer is missing, malformed or has no daily cap (all-free mode off).

export type BuildLimits = { used: number; limit: number; left: number };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

export function parseBuildLimits(body: unknown): BuildLimits | null {
  if (!isObj(body) || !isObj(body.builds)) return null;
  const used = count(body.builds.used);
  const limit = count(body.builds.limit);
  if (used === null || limit === null || limit === 0) return null;
  const left = count(body.builds.left) ?? Math.max(0, limit - used);
  return { used, limit, left: Math.min(left, limit) };
}

/** Translation key under create.composer, and its values. */
export function buildLimitsLine(l: BuildLimits): { key: string; values: Record<string, number> } {
  return l.left > 0 ? { key: 'buildsLeft', values: { left: l.left, limit: l.limit } } : { key: 'buildsNone', values: { limit: l.limit } };
}

export async function loadBuildLimits(get: (path: string) => Promise<unknown>): Promise<BuildLimits | null> {
  try {
    return parseBuildLimits(await get('/api/me/build-limits'));
  } catch {
    return null;
  }
}
