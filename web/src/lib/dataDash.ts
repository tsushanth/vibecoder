// Dashboard from a spreadsheet (switched on by the API: GET /api/projects/modes says dataDash: true). With it off the Create page and
// the project page are exactly as before. Pure helpers here (tested in dataDash.test.mts); the components live in components/builder/.

export interface DataFile {
  name: string;
  /** The file as base64 (no data: prefix). */
  data: string;
}

export const DATA_EXTENSIONS = ['csv', 'tsv', 'txt', 'xlsx'] as const;
export const DATA_ACCEPT = '.csv,.tsv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const MAX_DATA_BYTES = 5 * 1024 * 1024;

export type DataErrorCode =
  | 'data_missing' | 'data_type' | 'data_too_large' | 'data_unreadable' | 'data_empty'
  | 'data_too_many_rows' | 'data_too_many_columns' | 'data_too_big' | 'columns_changed' | 'save_failed';

/** The same first checks the API makes (backend lib/dataDash.js): a known extension, at most 5 MB, not empty. null when it may be sent. */
export function checkDataFile(name: string, size: number): DataErrorCode | null {
  const ext = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
  if (!(DATA_EXTENSIONS as readonly string[]).includes(ext)) return 'data_type';
  if (size > MAX_DATA_BYTES) return 'data_too_large';
  if (size === 0) return 'data_empty';
  return null;
}

const KEYS: Record<DataErrorCode, string> = {
  data_missing: 'dataDash.file.errors.unreadable',
  data_type: 'dataDash.file.errors.type',
  data_too_large: 'dataDash.file.errors.tooLarge',
  data_unreadable: 'dataDash.file.errors.unreadable',
  data_empty: 'dataDash.file.errors.empty',
  data_too_many_rows: 'dataDash.file.errors.tooManyRows',
  data_too_many_columns: 'dataDash.file.errors.tooManyColumns',
  data_too_big: 'dataDash.file.errors.tooBig',
  columns_changed: 'dataDash.file.errors.columnsChanged',
  save_failed: 'dataDash.errors.save',
};

/** Message key for an API refusal code; null for codes that are not about the spreadsheet. */
export function dataErrorKey(code: unknown): string | null {
  return typeof code === 'string' && Object.hasOwn(KEYS, code) ? KEYS[code as DataErrorCode] : null;
}

/** The build server's English failure lines for a dashboard (worker/server.js), shown translated. null for any other message. */
const SERVER_LINES: Record<string, string> = {
  'The dashboard could not be made. Please try again.': 'dataDash.errors.build',
  'Could not apply the change to the dashboard. Please try again.': 'dataDash.errors.change',
  'This project is not a dashboard': 'dataDash.errors.notDashboard',
};
export function dashErrorKey(message: unknown): string | null {
  return typeof message === 'string' ? SERVER_LINES[message.trim()] ?? null : null;
}

/** "data:...;base64,XXXX" -> "XXXX" (FileReader.readAsDataURL), or null. */
export function base64OfDataUrl(url: unknown): string | null {
  const s = typeof url === 'string' ? url : '';
  const i = s.indexOf(',');
  const data = i >= 0 ? s.slice(i + 1) : '';
  return data ? data : null;
}
