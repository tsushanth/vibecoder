import { createBrowserClient } from '@supabase/ssr';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './constants';
import { browserAuthLock } from './authLock';

export function createClient() {
  // browserAuthLock: a login lock left behind by another call no longer fails sign-in after 10 s (see authLock.ts).
  return createBrowserClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { lock: browserAuthLock } });
}
