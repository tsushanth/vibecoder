import { createClient } from './supabase';
import { withAuth as withAuthWith } from './withAuth';
import { viaHeaders } from './returnVia';

// The signed-in user's access token, or null when signed out or the lookup fails. Never throws: a request without a
// token still works on routes that do not require one, and the server answers 401 on those that do.
export async function currentAccessToken(): Promise<string | null> {
  try {
    const { data } = await createClient().auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

// viaHeaders() is empty unless this tab arrived from a tracked update link in the last 30 minutes.
export const withAuth = async (headers: Record<string, string>) => ({ ...(await withAuthWith(headers, currentAccessToken)), ...viaHeaders() });
