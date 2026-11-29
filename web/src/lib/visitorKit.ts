// The first-visitor kit on a creator's own published app page: copy the link, send it on WhatsApp, and see how many visits it has.
// Behind a flag that is off by default (NEXT_PUBLIC_FIRST_VISITOR_KIT=1 turns it on at build time). Web only.
//
// The WhatsApp link is recipient-less: https://wa.me/?text=<message>. It carries text only, never a phone number, so the creator picks
// who gets it inside WhatsApp. No QR code yet: the web app has no QR library and none is added here (see the pull request).

export const FIRST_VISITOR_KIT: boolean = process.env.NEXT_PUBLIC_FIRST_VISITOR_KIT === '1';

const MAX_TEXT = 500;

/** https://wa.me/?text=... with the message percent-encoded. Never contains a phone number. */
export function whatsappShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(String(text).slice(0, MAX_TEXT))}`;
}

export type KitVisits = { total: number; today: number; last7Days: number } | undefined;
export type KitState = 'unknown' | 'empty' | 'has_visits';

/** unknown = the count is not available (loading, signed out, error): never shown as zero. */
export function kitState(visits: KitVisits): KitState {
  if (!visits) return 'unknown';
  return visits.total === 0 ? 'empty' : 'has_visits';
}

export function visitsBucket(total: number): 'zero' | '1_9' | '10plus' {
  return total <= 0 ? 'zero' : total < 10 ? '1_9' : '10plus';
}

/** Whether the kit is drawn: flag on, the creator's own page, and the app is published. */
export function showKit({ flag = FIRST_VISITOR_KIT, isOwner, liveUrl }: { flag?: boolean; isOwner: boolean; liveUrl: string | null | undefined }): boolean {
  return flag && isOwner && typeof liveUrl === 'string' && /^https:\/\//.test(liveUrl);
}
