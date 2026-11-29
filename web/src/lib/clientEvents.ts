// Return-loop usage events from the web app (POST /api/events/client). First-party only, signed-in only, ids and fixed words only:
// no prompt, title, address or any typed text is ever sent. Every call is fire-and-forget and swallows its own failure, so a
// blocked network, an old API or a missing session can never affect a page. NEXT_PUBLIC_CLIENT_EVENTS=0 switches them all off.

export const CLIENT_EVENTS_ON: boolean = process.env.NEXT_PUBLIC_CLIENT_EVENTS !== '0';

export type ClientEventName =
  | 'project_opened'
  | 'share_clicked'
  | 'link_copied'
  | 'visitor_kit_shown'
  | 'door_shown'
  | 'door_clicked'
  | 'custom_domain_add_clicked';

export type ShareMethod = 'link' | 'qr' | 'system' | 'whatsapp';
export type VisitsBucket = 'zero' | '1_9' | '10plus';
export type EventSurface = 'home_list' | 'project_page' | 'visitor_kit' | 'publish_dialog' | 'email' | 'direct_link';

export interface ClientEventFields {
  projectId?: string;
  method?: ShareMethod;
  door?: string;
  surface?: EventSurface;
  visitsBucket?: VisitsBucket;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request body, or null when a project event has no valid project id (the server would refuse it anyway). */
export function clientEventBody(event: ClientEventName, input: ClientEventFields = {}): Record<string, string> | null {
  const fields = { ...input };
  // Only these three carry a project id (the per-project funnel needs it); the others never send one.
  const needsProject = event === 'project_opened' || event === 'share_clicked' || event === 'visitor_kit_shown';
  if (!needsProject) delete fields.projectId;
  if (needsProject && !(typeof fields.projectId === 'string' && UUID.test(fields.projectId))) return null;
  const body: Record<string, string> = { event };
  for (const [k, v] of Object.entries(fields)) if (typeof v === 'string' && v) body[k] = v;
  return body;
}

type Post = (path: string, body: Record<string, unknown>) => Promise<unknown>;

/** Sends the event. Never throws and never rejects. */
export function trackClientEvent(post: Post, event: ClientEventName, fields: ClientEventFields = {}, enabled: boolean = CLIENT_EVENTS_ON): void {
  try {
    if (!enabled) return;
    const body = clientEventBody(event, fields);
    if (!body) return;
    void Promise.resolve(post('/api/events/client', body)).catch(() => {});
  } catch {
    /* an event must never break a page */
  }
}

type KV = Pick<Storage, 'getItem' | 'setItem'>;

/** True the first time this key is seen in this browser tab session (so a re-render or reload loop is one event). Blocked storage counts as "first". */
export function firstThisSession(key: string, store: KV | null = sessionStoreOrNull()): boolean {
  try {
    if (!store) return true;
    if (store.getItem(key) === '1') return false;
    store.setItem(key, '1');
    return true;
  } catch {
    return true;
  }
}

function sessionStoreOrNull(): KV | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
