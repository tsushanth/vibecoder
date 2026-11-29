'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { API_URL } from '@/lib/constants';
import { withAuth } from '@/lib/authHeader';
import { MAX_IMPORT_HTML_BYTES, PROJECT_IMPORT, createCodeClient, formatBytes, toBase64, zipProblem } from '@/lib/codeAccess';

interface Props { userId: string; userName?: string; onClose: () => void }
type Result =
  | { kind: 'error'; text: string; findings?: { kind: string; file: string; line: number }[] }
  | { kind: 'ok'; projectId: string; count: number; skipped: number; reserved: string[]; warnings: string[] };

const KINDS = ['hardcoded_secret', 'external_request', 'unverifiable_request', 'external_script', 'private_request'];

/** Create a new private app from a static-site ZIP or one pasted HTML page. The server checks everything; this only picks the input. */
export function ImportDialog({ userId, userName, onClose }: Props) {
  const t = useTranslations();
  const router = useRouter();
  const client = useMemo(() => createCodeClient({ baseUrl: API_URL, withAuth }), []);
  const [tab, setTab] = useState<'zip' | 'paste'>('zip');
  const [zip, setZip] = useState<File | null>(null);
  const [html, setHtml] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  function pick(file: File | null) {
    setResult(null); setZip(null);
    if (!file) return;
    const problem = zipProblem(file);
    if (problem) { setResult({ kind: 'error', text: t(problem) }); return; }
    setZip(file);
  }

  async function submit() {
    if (busy) return;
    setResult(null);
    if (tab === 'zip' ? !zip : !html.trim()) return;
    if (tab === 'paste' && new TextEncoder().encode(html).length > MAX_IMPORT_HTML_BYTES) { setResult({ kind: 'error', text: t('import.error.tooLarge') }); return; }
    setBusy(true);
    try {
      const payload = tab === 'zip' ? { zip: toBase64(await zip!.arrayBuffer()) } : { html };
      const r = await client.importProject({ creatorId: userId, ...(userName ? { creatorName: userName } : {}), ...(name.trim() ? { title: name.trim() } : {}), ...payload });
      if (!r.ok) { setResult({ kind: 'error', text: t(r.errorKey), findings: r.findings }); return; }
      setResult({ kind: 'ok', projectId: r.projectId, count: r.fileCount, skipped: r.skipped, reserved: r.reserved, warnings: r.warnings });
    } catch {
      setResult({ kind: 'error', text: t('import.error.network') });
    } finally {
      setBusy(false);
    }
  }

  function warningText(w: string) {
    const [code, arg] = [w.split(':')[0], w.includes(':') ? w.slice(w.indexOf(':') + 1) : ''];
    if (code === 'missing_viewport_meta') return t('import.warn.missing_viewport_meta');
    if (code === 'external_resources') return t('import.warn.external_resources', { count: Number(arg) || 1 });
    if (code === 'missing_file') return t('import.warn.missing_file', { file: arg });
    return null;
  }

  const input = 'w-full rounded-lg border border-border bg-surface px-3 text-[15px] text-foreground';
  const tabBtn = (active: boolean) => `h-10 flex-1 rounded-lg text-sm font-medium transition ${active ? 'bg-accent text-white' : 'text-muted hover:bg-surface'}`;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-background/80" onClick={() => { if (!busy) onClose(); }} />
      <div role="dialog" aria-modal="true" aria-labelledby="import-title" className="relative max-h-[92vh] w-full max-w-lg overflow-auto rounded-t-xl border border-border bg-card p-5 sm:rounded-xl">
        <h3 id="import-title" className="font-display text-lg font-semibold">{t('import.title')}</h3>
        <p className="mt-2 text-sm text-muted">{t('import.intro')}</p>
        <dl className="mt-3 space-y-2 text-sm">
          <div><dt className="font-medium text-foreground">{t('import.worksTitle')}</dt><dd className="text-muted">{t('import.works')}</dd></div>
          <div><dt className="font-medium text-foreground">{t('import.notTitle')}</dt><dd className="text-muted">{t('import.not')}</dd></div>
        </dl>

        {result?.kind !== 'ok' && (
          <>
            <div role="tablist" className="mt-4 flex gap-1 rounded-xl bg-surface p-1">
              <button role="tab" aria-selected={tab === 'zip'} onClick={() => { setTab('zip'); setResult(null); }} className={tabBtn(tab === 'zip')}>{t('import.tabZip')}</button>
              <button role="tab" aria-selected={tab === 'paste'} onClick={() => { setTab('paste'); setResult(null); }} className={tabBtn(tab === 'paste')}>{t('import.tabPaste')}</button>
            </div>

            <div className="mt-3 grid gap-3">
              {tab === 'zip' ? (
                <label className="flex min-h-12 cursor-pointer flex-col justify-center rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted transition hover:bg-surface">
                  <span>{zip ? t('import.zipChosen', { name: zip.name.slice(0, 60), size: formatBytes(zip.size) }) : t('import.chooseZip')}</span>
                  <input type="file" accept=".zip,application/zip,application/x-zip-compressed" className="sr-only" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
                </label>
              ) : (
                <label className="grid gap-1 text-sm text-muted">{t('import.pasteLabel')}
                  <textarea value={html} onChange={(e) => setHtml(e.target.value)} rows={8} spellCheck={false} autoCapitalize="none" className={`${input} py-2 font-mono text-[13px]`} />
                </label>
              )}
              <label className="grid gap-1 text-sm text-muted">{t('import.titleLabel')}
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={`${input} h-11`} />
              </label>
            </div>
          </>
        )}

        <div aria-live="polite" className="mt-3 space-y-2 text-sm empty:hidden">
          {result?.kind === 'error' && (
            <>
              <p className="text-danger">{result.text}</p>
              {result.findings && result.findings.length > 0 && (
                <ul className="space-y-0.5 text-muted">
                  {result.findings.slice(0, 5).map((f, i) => (
                    // file names are drawn as text by React
                    <li key={i}>{t('import.found', { kind: KINDS.includes(f.kind) ? t(`import.kind.${f.kind}`) : f.kind, file: f.file, line: f.line })}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          {result?.kind === 'ok' && (
            <>
              <p className="text-success">{t('import.done', { count: result.count })}</p>
              {result.skipped - result.reserved.length > 0 && <p className="text-muted">{t('import.left', { count: result.skipped - result.reserved.length })}</p>}
              {result.reserved.length > 0 && <p className="text-muted">{t('import.reserved', { count: result.reserved.length, names: result.reserved.slice(0, 5).join(', ') + (result.reserved.length > 5 ? ', ...' : '') })}</p>}
              {result.warnings.map(warningText).filter(Boolean).length > 0 && (
                <div>
                  <p className="font-medium text-foreground">{t('import.warnings')}</p>
                  <ul className="list-disc pl-5 text-muted">{result.warnings.map((w, i) => { const x = warningText(w); return x ? <li key={i}>{x}</li> : null; })}</ul>
                </div>
              )}
            </>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button ref={closeRef} onClick={onClose} disabled={busy} className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition hover:bg-surface disabled:opacity-60">
            {result?.kind === 'ok' ? t('import.close') : t('import.cancel')}
          </button>
          {result?.kind === 'ok' ? (
            <button onClick={() => router.push(`/project/${result.projectId}`)} className="h-10 rounded-lg bg-accent px-4 text-sm font-semibold text-white transition hover:bg-accent-hover">{t('import.open')}</button>
          ) : (
            <button onClick={() => void submit()} disabled={busy || (tab === 'zip' ? !zip : !html.trim())} className="h-10 rounded-lg bg-accent px-4 text-sm font-semibold text-white transition hover:bg-accent-hover disabled:opacity-60">
              {busy ? t('import.importing') : t('import.submit')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The "Import a project" button and its dialog. Renders nothing unless the build has NEXT_PUBLIC_PROJECT_IMPORT=1. */
export function ImportLauncher({ userId, userName }: { userId: string; userName?: string }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  if (!PROJECT_IMPORT) return null;
  return (
    <>
      <button onClick={() => setOpen(true)} className="flex h-10 items-center rounded-lg border border-border px-3.5 text-[15px] font-medium text-foreground transition hover:bg-surface">
        {t('import.button')}
      </button>
      {open && <ImportDialog userId={userId} userName={userName} onClose={() => setOpen(false)} />}
    </>
  );
}
