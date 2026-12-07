'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/stores/authStore';
import { SCREENSHOT_COPY as COPY, NOTE_MAX } from '@/lib/fromScreenshotCopy';
import { browserImageEnv, imageFromTransfer, prepareScreenshot } from '@/lib/screenshotImage';
import { clearPendingScreenshot, savePendingScreenshot } from '@/lib/pendingScreenshot';

type Problem = 'type' | 'size' | 'empty' | 'unreadable' | 'keep';
const PROBLEM_TEXT: Record<Problem, string> = {
  type: COPY.errorType,
  size: COPY.errorSize,
  empty: COPY.errorEmpty,
  unreadable: COPY.errorUnreadable,
  keep: COPY.errorKeep,
};

/**
 * Paste, drop or choose a picture, see exactly what will be sent, read the consent line, then build. The picture is handed to the
 * Create page (which runs the ordinary build request with it as the reference picture) through lib/pendingScreenshot.ts; a person
 * who is not signed in goes to sign-up first, exactly as the landing page prompt does.
 */
export function FromScreenshot() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const authLoading = useAuthStore((s) => s.isLoading);

  const [image, setImage] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const env = useRef(browserImageEnv());

  const addFile = useCallback(async (file: File) => {
    setProblem(null);
    setBusy(true);
    const result = await prepareScreenshot(file, env.current);
    setBusy(false);
    if (!result.ok) {
      setProblem(result.reason);
      return;
    }
    setImage(result.base64);
  }, []);

  // A pasted screenshot works anywhere on the page. Text pasted into the note box is left alone: only a clipboard that holds a picture is taken.
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const file = imageFromTransfer<File>(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      void addFile(file);
    }
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [addFile]);

  // A picture kept from an earlier visit that never reached a build is dropped, not left in the browser.
  useEffect(() => {
    void clearPendingScreenshot();
  }, []);

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = imageFromTransfer<File>(e.dataTransfer);
    if (file) void addFile(file);
    else setProblem('type');
  }

  async function go(destination: string) {
    if (!image) return;
    setBusy(true);
    const kept = await savePendingScreenshot({ image, note });
    setBusy(false);
    if (!kept) {
      setProblem('keep');
      return;
    }
    router.push(destination);
  }

  const signedIn = !!user;
  const primary = 'inline-flex h-12 w-full items-center justify-center rounded-lg bg-accent px-6 font-semibold text-white transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60';

  return (
    <div className="mx-auto w-full max-w-2xl">
      <h1 className="font-display text-[32px] font-bold leading-[1.1] text-foreground sm:text-[44px]">{COPY.title}</h1>
      <p className="mt-3 max-w-[60ch] text-muted">{COPY.subtitle}</p>
      <p className="mt-2 max-w-[60ch] text-sm text-muted">{COPY.picturesNote}</p>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`mt-8 rounded-2xl border-2 border-dashed p-5 transition ${dragging ? 'border-accent bg-accent/5' : 'border-border bg-card'}`}
      >
        {image ? (
          <div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`data:image/jpeg;base64,${image}`} alt={COPY.previewAlt} className="mx-auto max-h-[420px] w-auto max-w-full rounded-lg border border-border" />
            <p className="mt-3 text-center text-sm text-muted">{COPY.previewLabel}</p>
            <div className="mt-2 flex flex-wrap justify-center gap-4 text-sm">
              <button type="button" onClick={() => fileRef.current?.click()} className="text-accent-hover underline-offset-2 hover:underline">{COPY.replacePicture}</button>
              <button type="button" onClick={() => { setImage(null); setProblem(null); }} className="text-muted underline-offset-2 hover:underline">{COPY.removePicture}</button>
            </div>
          </div>
        ) : (
          <div className="py-10 text-center text-muted">
            <p aria-live="polite">
              {dragging ? COPY.dropActive : COPY.dropPrompt}{' '}
              {!dragging && (
                <button type="button" onClick={() => fileRef.current?.click()} className="font-medium text-accent-hover underline underline-offset-2">{COPY.chooseFile}</button>
              )}
            </p>
            <p className="mt-2 text-sm text-subtle">{COPY.formatsHint}</p>
            {busy && <p className="mt-3 text-sm">{COPY.working}</p>}
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void addFile(f);
          }}
        />
      </div>

      {problem && <p role="alert" className="mt-3 text-sm text-danger">{PROBLEM_TEXT[problem]}</p>}

      {image && (
        <div className="mt-6">
          <label htmlFor="screenshot-note" className="block text-sm font-medium text-muted">{COPY.noteLabel}</label>
          <textarea
            id="screenshot-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_MAX}
            rows={2}
            placeholder={COPY.notePlaceholder}
            className="mt-2 block w-full resize-none rounded-xl border border-border bg-card px-4 py-3 text-foreground outline-none placeholder:text-subtle focus:border-accent"
          />

          {/* The consent text sits directly above the button and is visible before anything is sent. */}
          <div className="mt-5 rounded-xl border border-border bg-surface p-4 text-sm text-muted" data-testid="consent">
            <p className="font-medium text-foreground">{COPY.consentLine}</p>
            <p className="mt-2">{COPY.providerDisclosure}</p>
            <p className="mt-2">{COPY.noStorageLine}</p>
          </div>

          <div className="mt-4">
            <button type="button" disabled={busy || authLoading} onClick={() => void go(signedIn ? '/project/new' : '/signup')} className={primary}>
              {signedIn ? COPY.buildButton : COPY.signedOutButton}
            </button>
            {!signedIn && !authLoading && (
              <>
                <p className="mt-3 text-sm text-muted">{COPY.signedOutNote}</p>
                <button type="button" disabled={busy} onClick={() => void go('/login')} className="mt-2 text-sm text-accent-hover underline-offset-2 hover:underline">{COPY.haveAccount}</button>
              </>
            )}
          </div>
        </div>
      )}

    </div>
  );
}
