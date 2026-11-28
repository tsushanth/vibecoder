'use client';

import { useEffect } from 'react';
import { loadGaugemintTagInBrowser } from '@/lib/analytics';

/**
 * The Gaugemint visit counter (our own cookieless analytics). It replaces the plain script tag so every page view carries the
 * browser language and the site language as props, and so a browser with the opt-out flag never loads it. See lib/analytics.ts.
 * Rendered only by the public marketing pages and the bare /connect page, never by signed-in screens (see MarketingChrome.tsx).
 */
export function GaugemintTag() {
  useEffect(() => {
    loadGaugemintTagInBrowser();
  }, []);
  return null;
}
