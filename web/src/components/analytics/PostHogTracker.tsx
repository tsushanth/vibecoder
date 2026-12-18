'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAuthStore } from '@/stores/authStore';
import { isOptedOut } from '@/lib/analytics';
import { readFirstTouch } from '@/lib/signupSource';
import { capturePageview, firstSourceLabel, identifyUser, resetPostHog, startPostHog, type PostHogLike } from '@/lib/posthog';

const KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST;

function safeStore(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/**
 * PostHog for signed-in screens only (see lib/posthog.ts). Rendered by the (app) layout, which shows nothing until someone is signed in, and
 * never by the public marketing pages or the sign-in pages. With no NEXT_PUBLIC_POSTHOG_KEY it does nothing at all.
 */
export function PostHogTracker() {
  const pathname = usePathname();
  const userId = useAuthStore((s) => s.user?.id);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!KEY) return;
    let alive = true;
    void startPostHog({
      key: KEY,
      host: HOST,
      pathname,
      nav: window.navigator as unknown as { doNotTrack?: string | null; globalPrivacyControl?: boolean },
      win: window as unknown as { doNotTrack?: string | null },
      // The same browser flag that keeps staff out of the visit counts (?vb_ignore=1) marks their PostHog events as internal.
      internal: isOptedOut(safeStore()),
      currentPath: () => window.location.pathname,
      load: () => import('posthog-js').then((m) => m.default as unknown as PostHogLike),
    }).then((ok) => { if (alive) setRunning(ok); });
    return () => { alive = false; };
  }, [pathname]);

  useEffect(() => {
    if (!running) return;
    const store = safeStore();
    identifyUser(userId, store ? firstSourceLabel(readFirstTouch(store)) : undefined);
  }, [running, userId]);

  useEffect(() => {
    if (running) capturePageview(window.location.href);
  }, [running, pathname]);

  // Sign-out (no user left in the store): forget the person. Moving to a public page keeps the user, so nothing is reset then.
  useEffect(() => () => { if (!useAuthStore.getState().user) resetPostHog(); }, []);

  return null;
}
