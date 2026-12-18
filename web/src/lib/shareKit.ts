// First-visitor kit for a published app: the share links and the QR code shown to the creator. Pure helpers, no React.
// Always the PUBLIC address: the creator's signed open link (visits.openUrl) leaves their own browser out of the count and must
// never be shared, so these helpers refuse anything that carries the owner-visit parameter.
import qrcode from 'qrcode-generator';

const OWNER_PARAM = 'vb_own';

/** The address to share: https only, no owner-visit signature, no credentials. Null when the address is not safe to share. */
export function shareableUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    u.searchParams.delete(OWNER_PARAM);
    return u.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** WhatsApp share link: the text already holds the address (WhatsApp has no separate url field). */
export function whatsappShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/** Telegram share link: Telegram shows the address and the text separately, so the text should not repeat the address. */
export function telegramShareUrl(url: string, text: string): string {
  return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
}

/**
 * QR code of `value` as one SVG path in module units, with a 4-module quiet zone (the minimum the QR spec asks for).
 * Error correction M: survives a little blur or a phone screen's glare without making the code dense.
 */
export function qrSvgPath(value: string): { size: number; path: string } {
  const qr = qrcode(0, 'M');
  qr.addData(value, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  let path = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c)) continue;
      let run = 1;
      while (c + run < n && qr.isDark(r, c + run)) run++;
      path += `M${c + quiet} ${r + quiet}h${run}v1h-${run}z`;
      c += run - 1;
    }
  }
  return { size: n + quiet * 2, path };
}
