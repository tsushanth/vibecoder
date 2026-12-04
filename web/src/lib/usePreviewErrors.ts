'use client';

import { useCallback, useEffect, useState, type RefObject } from 'react';
import { api } from '@/lib/api';
import { addPreviewError, readPreviewMessage, type PreviewError } from '@/lib/previewErrors';

interface Seen {
  frame: string;
  errors: PreviewError[];
  dismissed: boolean;
}

const NONE: PreviewError[] = [];
const reported = new Set<string>(); // one "an error was shown" per project and page visit

/** What the app in the preview frame has thrown since that frame was loaded. A new frame starts clean. */
export function usePreviewErrors(frameRef: RefObject<HTMLIFrameElement | null>, frame: string, capture: boolean, projectId: string | null) {
  const [seen, setSeen] = useState<Seen>({ frame, errors: NONE, dismissed: false });

  useEffect(() => {
    if (!capture) return;
    const onMessage = (e: MessageEvent) => {
      // only the preview frame itself is listened to; any other window saying the same is ignored
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const error = readPreviewMessage(e.data);
      if (!error) return;
      setSeen((prev) => {
        const base = prev.frame === frame ? prev : { frame, errors: NONE, dismissed: false };
        const errors = addPreviewError(base.errors, error);
        return errors === base.errors ? base : { ...base, errors };
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameRef, frame, capture]);

  const errors = capture && seen.frame === frame && !seen.dismissed ? seen.errors : NONE;
  const shown = errors.length > 0;

  useEffect(() => {
    if (!shown || !projectId || reported.has(projectId)) return;
    reported.add(projectId);
    // counts only, never the error itself; a refusal or an older backend changes nothing
    api.post('/api/events/preview-error').catch(() => {});
  }, [shown, projectId]);

  const dismiss = useCallback(() => setSeen((prev) => ({ ...prev, dismissed: true })), []);
  return { errors, dismiss };
}
