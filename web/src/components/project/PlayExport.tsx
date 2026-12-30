'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api, ApiError } from '@/lib/api';
import { base64OfBytes, exportBody, KEY_ACCEPT, keyFileProblem, packageProblem, playErrorKey, type AttachedKey } from '@/lib/playExport';

type Info = { packageName: string; locked: boolean; defaultPackage: string };
type ExportResponse = { success: boolean; kind?: 'first' | 'update'; file?: string; fileName?: string };

const btn = 'flex h-10 items-center gap-2 rounded-lg border border-border px-3.5 text-[15px] font-medium text-foreground transition hover:bg-surface disabled:opacity-60';
const btnPrimary = 'inline-flex min-h-10 items-center justify-center rounded-lg bg-accent px-4 font-semibold text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50';
const input = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-[15px] text-foreground focus:border-accent focus:outline-none';

function saveZip(base64: string, fileName: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = /^[\w.-]+$/.test(fileName) ? fileName : 'app-google-play.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * "Download for Google Play" for the project's owner (shown only while GET /api/projects/modes says aabExport: true).
 * First release: pick the package name once; the download carries a new upload key. Update: attach the .jks and its password,
 * which are sent once with this request and kept nowhere (the file and password live only in this component's state until it closes).
 */
export function PlayExport({ projectId, disabled }: { projectId: string; disabled?: boolean }) {
  const t = useTranslations('playExport');
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const [infoFailed, setInfoFailed] = useState(false);
  const [pkg, setPkg] = useState('');
  const [mode, setMode] = useState<'first' | 'update'>('first');
  const [keyFile, setKeyFile] = useState<{ name: string; jks: string } | null>(null);
  const [password, setPassword] = useState('');
  const [alias, setAlias] = useState('upload');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || info) return;
    let live = true;
    api.get<Info & { success: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/export-aab`)
      .then((r) => { if (!live) return; setInfo(r); setPkg(r.packageName); if (r.locked) setMode('update'); })
      .catch(() => { if (live) setInfoFailed(true); });
    return () => { live = false; };
  }, [open, info, projectId]);

  function close() {
    setOpen(false);
    setKeyFile(null);
    setPassword('');
    setError(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function onKeyFile(f: File | undefined) {
    setError(null);
    setKeyFile(null);
    if (!f) return;
    const problem = keyFileProblem(f.name, f.size);
    if (problem) { setError(t(playErrorKey(problem).replace(/^playExport\./, ''))); return; }
    try {
      setKeyFile({ name: f.name, jks: base64OfBytes(await f.arrayBuffer()) });
    } catch {
      setError(t('errors.keySize'));
    }
  }

  async function submit() {
    if (!info || busy) return;
    setError(null);
    setDone(null);
    const locked = info.locked;
    if (!locked) {
      const p = packageProblem(pkg.trim(), info.defaultPackage);
      if (p) { setError(t(playErrorKey(p).replace(/^playExport\./, ''))); return; }
    }
    let key: AttachedKey | null = null;
    if (mode === 'update') {
      if (!keyFile) { setError(t('errors.keyMissing')); return; }
      if (!password) { setError(t('errors.passwordMissing')); return; }
      key = { jks: keyFile.jks, password, alias };
    }
    setBusy(true);
    try {
      const r = await api.post<ExportResponse>(`/api/projects/${encodeURIComponent(projectId)}/export-aab`, exportBody({ packageName: pkg, locked, key }));
      if (!r.success || !r.file) throw new Error('no file');
      saveZip(r.file, r.fileName || 'app-google-play.zip');
      setDone(t(r.kind === 'update' ? 'doneUpdate' : 'doneFirst'));
      if (!locked) setInfo({ ...info, packageName: pkg.trim(), locked: true });
      setPassword('');
      setKeyFile(null);
      if (fileRef.current) fileRef.current.value = '';
    } catch (err) {
      const code = err instanceof ApiError ? (err.data as { code?: unknown } | undefined)?.code : undefined;
      setError(t(playErrorKey(code).replace(/^playExport\./, '')));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="space-y-1">
        <button onClick={() => { setDone(null); setOpen(true); }} disabled={disabled} className={btn}>
          <svg className="h-4 w-4 text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M5 3.5v17l14-8.5L5 3.5z" />
          </svg>
          {t('button')}
        </button>
        {done && <p className="text-sm text-success" aria-live="polite">{done}</p>}
      </div>
    );
  }

  return (
    <section className="w-full max-w-xl space-y-4 rounded-xl border border-border p-4" aria-label={t('title')}>
      <div>
        <h3 className="font-semibold text-foreground">{t('title')}</h3>
        <p className="mt-1 text-sm text-muted">{t('intro')}</p>
      </div>

      {!info && !infoFailed && <p className="text-sm text-muted">…</p>}
      {infoFailed && <p className="text-sm text-danger">{t('errors.failed')}</p>}

      {info && (
        <>
          {info.locked ? (
            <p className="text-sm text-foreground">{t('packageLocked', { name: info.packageName })}</p>
          ) : (
            <label className="block space-y-1">
              <span className="text-sm font-medium text-foreground">{t('packageLabel')}</span>
              <input className={input} value={pkg} onChange={(e) => setPkg(e.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off" maxLength={100} />
              <span className="block text-xs text-muted">{t('packageHint')}</span>
            </label>
          )}

          <fieldset className="space-y-2">
            <label className="flex items-start gap-2 text-sm text-foreground">
              <input type="radio" name="play-mode" checked={mode === 'first'} onChange={() => setMode('first')} className="mt-1" />
              <span>{t('first')}</span>
            </label>
            <label className="flex items-start gap-2 text-sm text-foreground">
              <input type="radio" name="play-mode" checked={mode === 'update'} onChange={() => setMode('update')} className="mt-1" />
              <span>{t('update')}</span>
            </label>
          </fieldset>

          {mode === 'first' ? (
            <p className="text-xs text-muted">{t('firstHint')}</p>
          ) : (
            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-sm font-medium text-foreground">{t('keyLabel')}</span>
                <input ref={fileRef} type="file" accept={KEY_ACCEPT} onChange={(e) => void onKeyFile(e.target.files?.[0])} className="block text-sm" />
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-medium text-foreground">{t('passwordLabel')}</span>
                <input type="password" className={input} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-medium text-foreground">{t('aliasLabel')}</span>
                <input className={input} value={alias} onChange={(e) => setAlias(e.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off" />
              </label>
              <p className="text-xs text-muted">{t('keyHint')}</p>
            </div>
          )}

          <div aria-live="polite" className="space-y-1 text-sm empty:hidden">
            {busy && <p className="text-muted">{t('building')}</p>}
            {error && <p className="text-danger">{error}</p>}
            {done && <p className="text-success">{done}</p>}
          </div>

          <div className="flex gap-2">
            <button onClick={() => void submit()} disabled={busy || disabled} className={btnPrimary}>{t('download')}</button>
            <button onClick={close} disabled={busy} className={btn}>{t('cancel')}</button>
          </div>
        </>
      )}
      {!info && <button onClick={close} className={btn}>{t('cancel')}</button>}
    </section>
  );
}
