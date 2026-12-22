// Project knowledge (parity item 4): the maker's standing instructions for one app, written once and sent by the API with every
// change. GET/PUT /api/projects/:id/knowledge; the API checks the text and owns the limit. Error results carry a translation key.
const on = (v: string | undefined) => v === '1' || v === 'true';
/** Shows the section. The API is the gate (404 when its own switch is off); this only hides it. */
export const KNOWLEDGE_UI: boolean = on(process.env.NEXT_PUBLIC_KNOWLEDGE_UI);
export const KNOWLEDGE_MAX = 1500;

export type KnowledgeErrorKey =
  | 'parity.knowledge.error.signIn' | 'parity.knowledge.error.tooLong' | 'parity.knowledge.error.code'
  | 'parity.knowledge.error.url' | 'parity.knowledge.error.secret' | 'parity.knowledge.error.unknown' | 'parity.knowledge.error.network';

export function knowledgeErrorKey(status: number, code?: unknown): KnowledgeErrorKey {
  if (status === 401 || status === 403) return 'parity.knowledge.error.signIn';
  if (code === 'knowledge_too_long') return 'parity.knowledge.error.tooLong';
  if (code === 'prompt_code') return 'parity.knowledge.error.code';
  if (code === 'prompt_url') return 'parity.knowledge.error.url';
  if (code === 'knowledge_secret') return 'parity.knowledge.error.secret';
  return 'parity.knowledge.error.unknown';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type WithAuth = (h: Record<string, string>) => Promise<Record<string, string>>;
type Result = { ok: true; knowledge: string } | { ok: false; errorKey: KnowledgeErrorKey; hidden?: boolean };

export function createKnowledgeClient({ baseUrl, withAuth, fetchImpl = fetch }: { baseUrl: string; withAuth: WithAuth; fetchImpl?: typeof fetch }) {
  const path = (id: string) => { if (!UUID.test(id)) throw new Error('bad project id'); return `${baseUrl}/api/projects/${id}/knowledge`; };
  const parse = async (r: Response): Promise<Result> => {
    let body: Record<string, unknown> | null = null;
    try { body = (await r.json()) as Record<string, unknown>; } catch { body = null; }
    if (r.status === 404) return { ok: false, errorKey: 'parity.knowledge.error.unknown', hidden: true };
    if (!r.ok) return { ok: false, errorKey: knowledgeErrorKey(r.status, body?.code) };
    return { ok: true, knowledge: typeof body?.knowledge === 'string' ? body.knowledge : '' };
  };
  return {
    async read(projectId: string, userId: string): Promise<Result> {
      try { return await parse(await fetchImpl(`${path(projectId)}?userId=${encodeURIComponent(userId)}`, { headers: await withAuth({}) })); }
      catch { return { ok: false, errorKey: 'parity.knowledge.error.network' }; }
    },
    async save(projectId: string, userId: string, knowledge: string): Promise<Result> {
      if (knowledge.trim().length > KNOWLEDGE_MAX) return { ok: false, errorKey: 'parity.knowledge.error.tooLong' };
      try {
        return await parse(await fetchImpl(path(projectId), { method: 'PUT', headers: await withAuth({ 'Content-Type': 'application/json' }), body: JSON.stringify({ userId, knowledge }) }));
      } catch { return { ok: false, errorKey: 'parity.knowledge.error.network' }; }
    },
  };
}
