// Data view in the web app: pure helpers and a small client for /api/projects/:id/data. What other people typed into a published app is
// hostile text, so nothing here builds markup: values become strings that the panel draws as text nodes. The switch defaults OFF; the
// server is the gate (it answers 404 while its own switch is off), the switch here only hides the panel. Error results carry a
// translation key, never server text.

// Read at BUILD time (NEXT_PUBLIC_* is inlined), like NEXT_PUBLIC_CODE_VIEW.
const on = (v: string | undefined) => v === '1' || v === 'true';
export const DATA_VIEW: boolean = on(process.env.NEXT_PUBLIC_DATA_VIEW);

export const PAGE_SIZE = 50;
export const ACCESS_KEYS = ['owner', 'public_read', 'authenticated', 'private', 'inbox', 'submit', 'guest', 'maker_write'] as const; // every level the platform has (platform/data/schema.js ACCESS): a table of a missing level was silently left out of the panel
export type Access = (typeof ACCESS_KEYS)[number];
export type Target = 'published' | 'preview';

export interface DataColumn { name: string; type: string }
export interface DataTable { name: string; access: Access; rows: number; viewable: boolean; people: boolean; columns: DataColumn[] }
export interface DataOverview { target: Target; available: Target[]; tables: DataTable[] }
export interface DataPage { page: number; columns: DataColumn[]; rows: Record<string, unknown>[]; hasMore: boolean }

export const DATA_ERROR_KEYS = [
  'data.error.signIn', 'data.error.forbidden', 'data.error.notFound', 'data.error.unavailable', 'data.error.rateLimited', 'data.error.tooLarge', 'data.error.network', 'data.error.unknown',
] as const;
export type DataErrorKey = (typeof DATA_ERROR_KEYS)[number];

export function dataErrorKey(status: number): DataErrorKey {
  if (status === 401) return 'data.error.signIn';
  if (status === 403) return 'data.error.forbidden';
  if (status === 404) return 'data.error.notFound';
  if (status === 413) return 'data.error.tooLarge';
  if (status === 429) return 'data.error.rateLimited';
  if (status === 502 || status === 503 || status === 504) return 'data.error.unavailable';
  return 'data.error.unknown';
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const NAME = /^[a-z][a-z0-9_]{0,40}$/;
const TYPE = /^[a-z]{2,12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseColumns(v: unknown): DataColumn[] {
  const out: DataColumn[] = [];
  for (const c of Array.isArray(v) ? v : []) if (isObj(c) && typeof c.name === 'string' && NAME.test(c.name) && typeof c.type === 'string' && TYPE.test(c.type)) out.push({ name: c.name, type: c.type });
  return out;
}

/** Only well-formed entries; anything else from the server is dropped, never rendered. */
export function parseOverview(raw: unknown): DataOverview | null {
  if (!isObj(raw) || !Array.isArray(raw.tables)) return null;
  const tables: DataTable[] = [];
  for (const t of raw.tables) {
    if (!isObj(t) || typeof t.name !== 'string' || !NAME.test(t.name) || !(ACCESS_KEYS as readonly string[]).includes(String(t.access))) continue;
    tables.push({
      name: t.name, access: t.access as Access, rows: typeof t.rows === 'number' && Number.isFinite(t.rows) && t.rows >= 0 ? Math.floor(t.rows) : 0,
      viewable: t.viewable === true, people: t.people === true, columns: parseColumns(t.columns),
    });
  }
  const available = (Array.isArray(raw.available) ? raw.available : []).filter((a): a is Target => a === 'published' || a === 'preview');
  return { target: raw.target === 'preview' ? 'preview' : 'published', available, tables };
}

export function parsePage(raw: unknown): DataPage | null {
  if (!isObj(raw) || !Array.isArray(raw.rows)) return null;
  const columns = parseColumns(raw.columns);
  if (!columns.length) return null;
  return { page: typeof raw.page === 'number' && raw.page >= 0 ? Math.floor(raw.page) : 0, columns, rows: raw.rows.filter(isObj), hasMore: raw.hasMore === true };
}

const MAX_CELL = 2000;
/** The text to draw for a cell. Always a plain string: the panel puts it in a text node, never in markup. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return s.length > MAX_CELL ? `${s.slice(0, MAX_CELL)}…` : s;
}

/** A download name that cannot carry a path or a quote. */
export function exportFileName(table: string, format: 'csv' | 'json', now = new Date()): string {
  const safe = NAME.test(table) ? table : 'data';
  return `${safe}-${now.toISOString().slice(0, 10).replace(/-/g, '')}.${format}`;
}

export function dataPath(projectId: string, ...rest: string[]): string {
  if (!UUID.test(projectId)) throw new Error('bad project id');
  for (const r of rest) if (!/^[A-Za-z0-9_-]{1,64}$/.test(r)) throw new Error('bad path part');
  return `/api/projects/${projectId}/data${rest.length ? `/${rest.join('/')}` : ''}`;
}

type WithAuth = (h: Record<string, string>) => Promise<Record<string, string>>;
export interface DataClientDeps { baseUrl: string; withAuth: WithAuth; fetchImpl?: typeof fetch }
type Fail = { ok: false; status: number; errorKey: DataErrorKey };
const jsonOrNull = async (r: Response): Promise<unknown> => { try { return await r.json(); } catch { return null; } };

export function createDataClient({ baseUrl, withAuth, fetchImpl = fetch }: DataClientDeps) {
  const call = async (path: string, method = 'GET') => fetchImpl(`${baseUrl}${path}`, { method, headers: await withAuth({}) });
  const fail = (status: number): Fail => ({ ok: false, status, errorKey: dataErrorKey(status) });
  const net: Fail = { ok: false, status: 0, errorKey: 'data.error.network' };
  const q = (target: Target | undefined) => (target ? `?app=${target}` : '');
  return {
    async overview(projectId: string, target?: Target): Promise<{ ok: true; data: DataOverview } | Fail> {
      try {
        const r = await call(`${dataPath(projectId)}${q(target)}`);
        if (!r.ok) return fail(r.status);
        const data = parseOverview(await jsonOrNull(r));
        return data ? { ok: true, data } : fail(500);
      } catch { return net; }
    },
    async page(projectId: string, table: string, page: number, target?: Target): Promise<{ ok: true; data: DataPage } | Fail> {
      try {
        const r = await call(`${dataPath(projectId, table)}?page=${Math.max(0, Math.floor(page))}${target ? `&app=${target}` : ''}`);
        if (!r.ok) return fail(r.status);
        const data = parsePage(await jsonOrNull(r));
        return data ? { ok: true, data } : fail(500);
      } catch { return net; }
    },
    async export(projectId: string, table: string, format: 'csv' | 'json', target?: Target): Promise<{ ok: true; blob: Blob; rows: number; truncated: boolean } | Fail> {
      try {
        const r = await call(`${dataPath(projectId, table, 'export')}?format=${format}${target ? `&app=${target}` : ''}`);
        if (!r.ok) return fail(r.status);
        const rows = Number(r.headers.get('x-export-rows') ?? 0);
        return { ok: true, blob: await r.blob(), rows: Number.isFinite(rows) && rows > 0 ? Math.floor(rows) : 0, truncated: r.headers.get('x-export-truncated') === '1' };
      } catch { return net; }
    },
    async deleteRow(projectId: string, table: string, rowId: string, target?: Target): Promise<{ ok: true } | Fail> {
      try {
        if (!UUID.test(rowId)) return fail(400);
        const r = await call(`${dataPath(projectId, table, 'rows', rowId)}${q(target)}`, 'DELETE');
        return r.ok ? { ok: true } : fail(r.status);
      } catch { return net; }
    },
    async deletePerson(projectId: string, table: string, rowId: string, target?: Target): Promise<{ ok: true } | Fail> {
      try {
        if (!UUID.test(rowId)) return fail(400);
        const r = await call(`${dataPath(projectId, table, 'people', rowId)}${q(target)}`, 'DELETE');
        return r.ok ? { ok: true } : fail(r.status);
      } catch { return net; }
    },
  };
}
