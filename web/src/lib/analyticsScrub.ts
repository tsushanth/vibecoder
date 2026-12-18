// Product analytics (PostHog) must never receive a secret that travels in an address. In this app that is the Telegram id on /connect
// (?tg_id=<id>), sign-in return addresses (?redirect=/connect?tg_id=...), and the code or tokens an auth provider puts in the query or the
// fragment (?code=, #access_token=). posthog-js puts the full address on every event ($current_url, $pathname, $referrer, $initial_*), so
// before_send runs every string of every event through scrubPrivateUrls first. Pure functions, no DOM, safe for the browser bundle.

// An email address anywhere in a string (an exception message, say) is replaced too: PostHog must never hold one.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const PRIVATE_PARAM = /([?&#])(tg_id|code|token|token_hash|access_token|refresh_token|id_token|provider_token|provider_refresh_token|state|key|secret|redirect|redirect_to|next|email)=[^&#\s"'<>]*/gi;

/** "https://vibebuild.cc/connect?tg_id=123&src=tg" -> "https://vibebuild.cc/connect?tg_id=<private>&src=tg". Strings without such a parameter pass through unchanged. */
export function scrubPrivateUrls(s: string): string {
  return s.replace(PRIVATE_PARAM, '$1$2=<private>').replace(EMAIL, '<email>');
}

const MAX_DEPTH = 6;

function scrubValue(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return scrubPrivateUrls(v);
  if (depth > MAX_DEPTH || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => scrubValue(x, depth + 1));
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = scrubValue(x, depth + 1);
  return o;
}

/** Scrubs every string in an event's property bag (a few levels deep: $set / $set_once carry the first-seen address, $exception_list the stack). */
export function scrubProps<T extends Record<string, unknown> | undefined>(props: T): T {
  return (props ? scrubValue(props, 0) : props) as T;
}
