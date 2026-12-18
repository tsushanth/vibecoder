'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import {
  cellText,
  createDataClient,
  exportFileName,
  type DataErrorKey,
  type DataOverview,
  type DataPage,
  type DataTable,
  type Target,
} from '@/lib/dataView';
import { VisitorsSection } from './VisitorsSection';

interface Props {
  projectId: string;
  /** Change this to re-read the data (for example after a build finishes or the app is published). */
  reloadKey?: string | number;
}

type Load =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; data: DataOverview }
  | { state: 'hidden' }
  | { state: 'error'; errorKey: DataErrorKey };

type Rows = { state: 'loading' } | { state: 'ready'; data: DataPage } | { state: 'error'; errorKey: DataErrorKey };

// What the maker's published app collected. Everything in a row was typed by other people, so every cell is drawn as a plain text
// node (never markup, a link or an image), and nothing here shows an email address except an inbox table's "Sent by".
export function DataPanel({ projectId, reloadKey }: Props) {
  const t = useTranslations();
  const client = useMemo(() => createDataClient({ baseUrl: API_URL, withAuth }), []);
  const [load, setLoad] = useState<Load>({ state: 'idle' });
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Target | undefined>(undefined);
  const [viewing, setViewing] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<Rows | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const apply = useCallback((r: Awaited<ReturnType<typeof client.overview>>, want?: Target) => {
    if (r.ok) { setLoad({ state: 'ready', data: r.data }); setTarget((cur) => want ?? cur ?? r.data.target); return; }
    // the switch is off on the server, or there is nothing for this project: say nothing
    if (r.status === 404 || r.status === 503) setLoad({ state: 'hidden' });
    else setLoad({ state: 'error', errorKey: r.errorKey });
  }, [client]);

  const read = useCallback(async (want?: Target) => {
    setLoad({ state: 'loading' });
    apply(await client.overview(projectId, want), want);
  }, [client, projectId, apply]);

  // The panel stays out of the way until opened, and the first read happens on open: opening it is the measured event.
  useEffect(() => {
    if (!open) return;
    let live = true;
    void client.overview(projectId, target).then((r) => { if (live) apply(r, target); });
    return () => { live = false; };
  }, [open, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const readRows = useCallback(async (table: string, p: number) => {
    setRows({ state: 'loading' });
    const r = await client.page(projectId, table, p, target);
    setRows(r.ok ? { state: 'ready', data: r.data } : { state: 'error', errorKey: r.errorKey });
  }, [client, projectId, target]);

  const openTable = (table: string) => { setViewing(table); setPage(0); setNote(null); void readRows(table, 0); };
  const goPage = (p: number) => { if (viewing) { setPage(p); void readRows(viewing, p); } };
  const switchTarget = (next: Target) => { setTarget(next); setViewing(null); setRows(null); setNote(null); void read(next); };

  const exportTable = async (table: string, format: 'csv' | 'json') => {
    setBusy(true); setNote({ kind: 'ok', text: t('data.exporting') });
    const r = await client.export(projectId, table, format, target);
    setBusy(false);
    if (!r.ok) { setNote({ kind: 'error', text: t(r.errorKey) }); return; }
    const url = URL.createObjectURL(r.blob);
    const a = document.createElement('a');
    a.href = url; a.download = exportFileName(table, format);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setNote({ kind: 'ok', text: r.truncated ? t('data.exportedPartly', { count: r.rows }) : t('data.exported') });
  };

  const removeRow = async (table: string, rowId: string, person: boolean) => {
    if (!window.confirm(t(person ? 'data.deletePersonConfirm' : 'data.deleteRowConfirm'))) return;
    setBusy(true); setNote(null);
    const r = person ? await client.deletePerson(projectId, table, rowId, target) : await client.deleteRow(projectId, table, rowId, target);
    setBusy(false);
    if (!r.ok) { setNote({ kind: 'error', text: t(r.errorKey) }); return; }
    setNote({ kind: 'ok', text: t(person ? 'data.deletePersonDone' : 'data.deleteRowDone') });
    void read(target);
    void readRows(table, page);
  };

  // No app database (or the table view is off): the panel still shows the visitor numbers.
  const data = load.state === 'ready' ? load.data : null;
  const table: DataTable | undefined = data?.tables.find((x) => x.name === viewing);
  // a contact typed by a visitor who did not sign in (a "submit" table) is shown as typed, and marked as not checked by anyone
  const columnLabel = (c: { name: string; type?: string }) => (c.name === 'submitter' ? t('data.submitter') : c.name === 'created_at' ? t('data.createdAt') : c.type === 'unverified' ? `${c.name} · ${t('data.notVerified')}` : c.name);

  return (
    <section className="border-t border-border py-6" aria-labelledby="data-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="data-title" className="font-display text-lg font-semibold">{t('data.title')}</h2>
          <p className="mt-1 text-sm text-muted">{t('data.hint')}</p>
        </div>
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface">
          {open ? t('data.hide') : t('data.show')}
        </button>
      </div>
      <div aria-live="polite" className="mt-2 text-sm empty:hidden">
        {note && <p className={note.kind === 'ok' ? 'text-success' : 'text-danger'}>{note.text}</p>}
      </div>

      {open && (
        <div className="mt-4">
          <VisitorsSection projectId={projectId} reloadKey={reloadKey} />
          {(load.state === 'loading' || load.state === 'idle') && <p className="text-muted">{t('data.loading')}</p>}
          {load.state === 'error' && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-warning">{t(load.errorKey)}</p>
              {load.errorKey !== 'data.error.signIn' && load.errorKey !== 'data.error.forbidden' && (
                <button onClick={() => void read(target)} className="h-10 shrink-0 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface">{t('data.retry')}</button>
              )}
            </div>
          )}

          {data && data.available.length > 1 && (
            <div role="group" className="mb-3 flex gap-2">
              {data.available.map((a) => (
                <button key={a} onClick={() => switchTarget(a)} aria-pressed={a === data.target} className={`h-9 rounded-lg border px-3 text-sm transition ${a === data.target ? 'border-accent bg-surface font-medium' : 'border-border hover:bg-surface'}`}>
                  {t(`data.app.${a}`)}
                </button>
              ))}
            </div>
          )}

          {data && data.tables.length === 0 && <p className="text-muted">{t('data.empty')}</p>}

          {data && data.tables.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border bg-card">
              {data.tables.map((tb) => (
                <li key={tb.name} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="font-medium">{tb.name}</p>
                    <p className="text-xs text-muted">{t(`data.access.${tb.access}`)} · {t('data.rows', { count: tb.rows })}</p>
                    {!tb.viewable && <p className="text-xs text-muted">{t('data.notShown')}</p>}
                  </div>
                  {tb.viewable && (
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => (viewing === tb.name ? (setViewing(null), setRows(null)) : openTable(tb.name))} disabled={busy} className="h-9 rounded-lg border border-border px-3 text-sm transition hover:bg-surface disabled:opacity-60">
                        {viewing === tb.name ? t('data.close') : t('data.view')}
                      </button>
                      <button onClick={() => void exportTable(tb.name, 'csv')} disabled={busy || tb.rows === 0} className="h-9 rounded-lg border border-border px-3 text-sm transition hover:bg-surface disabled:opacity-60">{t('data.exportCsv')}</button>
                      <button onClick={() => void exportTable(tb.name, 'json')} disabled={busy || tb.rows === 0} className="h-9 rounded-lg border border-border px-3 text-sm transition hover:bg-surface disabled:opacity-60">{t('data.exportJson')}</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {table && rows && (
            <div className="mt-4">
              <h3 className="text-sm font-medium text-muted">{table.name}</h3>
              {rows.state === 'loading' && <p className="mt-2 text-muted">{t('data.loading')}</p>}
              {rows.state === 'error' && (
                <div role="alert" className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-warning">{t(rows.errorKey)}</p>
                  <button onClick={() => void readRows(table.name, page)} className="h-9 rounded-lg border border-border px-3 text-sm transition hover:bg-surface">{t('data.retry')}</button>
                </div>
              )}
              {rows.state === 'ready' && (
                <>
                  {rows.data.rows.length === 0 ? <p className="mt-2 text-muted">{t('data.noRows')}</p> : (
                    // Narrow card: each row is its own block with the column name above each value. Wide card: a table. Long values wrap in both, so nothing needs sideways scrolling.
                    <div className="@container mt-2 max-h-[28rem] overflow-y-auto overflow-x-hidden rounded-lg border border-border bg-card">
                      <table className="block w-full text-left text-sm @xl:table">
                        <thead className="sr-only @xl:not-sr-only @xl:table-header-group @xl:sticky @xl:top-0 @xl:bg-surface @xl:text-xs @xl:text-muted">
                          <tr className="@xl:table-row">
                            {rows.data.columns.filter((c) => c.name !== 'id').map((c) => (
                              <th key={c.name} scope="col" className="px-3 py-2 font-medium">{columnLabel(c)}</th>
                            ))}
                            <th scope="col" className="px-3 py-2" />
                          </tr>
                        </thead>
                        <tbody className="block divide-y divide-border @xl:table-row-group">
                          {rows.data.rows.map((row, i) => {
                            const id = typeof row.id === 'string' ? row.id : '';
                            return (
                              <tr key={id || i} className="block px-3 py-2 align-top @xl:table-row @xl:p-0">
                                {rows.data.columns.filter((c) => c.name !== 'id').map((c) => (
                                  // A text node in a cell: a value holding markup, a link or an image address is shown as characters.
                                  <td key={c.name} data-label={columnLabel(c)} className="block min-w-0 whitespace-pre-wrap py-1 [overflow-wrap:anywhere] before:block before:text-xs before:text-muted before:content-[attr(data-label)] @xl:table-cell @xl:px-3 @xl:py-2 @xl:before:hidden">{cellText(row[c.name])}</td>
                                ))}
                                <td className="block py-1 @xl:table-cell @xl:px-3 @xl:py-2 @xl:text-right">
                                  {id && (
                                    <div className="flex flex-wrap gap-1 @xl:justify-end">
                                      <button onClick={() => void removeRow(table.name, id, false)} disabled={busy} className="rounded px-2 py-1 text-danger transition hover:bg-surface disabled:opacity-60">{t('data.deleteRow')}</button>
                                      {table.people && <button onClick={() => void removeRow(table.name, id, true)} disabled={busy} className="rounded px-2 py-1 text-danger transition hover:bg-surface disabled:opacity-60">{t('data.deletePerson')}</button>}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <p className="text-xs text-muted">{t('data.cutNote')}</p>
                    <div className="flex items-center gap-2">
                      <button onClick={() => goPage(page - 1)} disabled={page === 0} className="h-9 rounded-lg border border-border px-3 transition hover:bg-surface disabled:opacity-60">{t('data.previous')}</button>
                      <span className="text-muted">{t('data.page', { page: page + 1 })}</span>
                      <button onClick={() => goPage(page + 1)} disabled={!rows.data.hasMore} className="h-9 rounded-lg border border-border px-3 transition hover:bg-surface disabled:opacity-60">{t('data.next')}</button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
