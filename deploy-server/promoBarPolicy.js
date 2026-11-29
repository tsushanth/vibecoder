// Whether a published page carries the "Built with VibeBuild" bar.
//
//   VIBEBUILD_PROMO_BAR_CONTROL unset or off -> the bar is on every published page, exactly as before: no lookup, no new query.
//   VIBEBUILD_PROMO_BAR_CONTROL=1            -> the creator's per-project setting (deployments.hide_promo_bar, written by the API) is honoured:
//                                               hidden = no bar, only the small Report link. Default (nothing stored) = the bar is shown.
//
// Hiding is allowed on a vibebuild.cc subdomain and always on a verified custom domain (the deploy server only maps domains that are
// active). Anything that goes wrong reading the setting shows the bar: a lookup failure never hides branding by accident.

import { promoScript, promoReportOnlyScript } from "./promoBar.js";

const ON_WORDS = new Set(["1", "true", "on", "yes"]);
const PREVIEW = /^preview-/;

export function promoBarControlEnabled(env = process.env) {
  const v = env.VIBEBUILD_PROMO_BAR_CONTROL;
  if (v === undefined || v === null) return false;
  return ON_WORDS.has(String(v).trim().toLowerCase());
}

/** The decision, with every input explicit so it can be tested. `host` is "subdomain" or "custom" (a verified custom domain). */
export function shouldHidePromoBar({ controlEnabled, hideSetting, host }) {
  if (!controlEnabled) return false;
  if (host !== "subdomain" && host !== "custom") return false;
  return hideSetting === true;
}

/**
 * A cached reader of the stored setting. `read(subdomain)` resolves to { hidden: boolean } or { error }.
 * Cached for `ttlMs` so a creator's change shows within about a minute and a busy app costs one query a minute.
 */
export function createHideLookup({ read, ttlMs = 60_000, maxEntries = 5000, now = Date.now }) {
  const cache = new Map();
  return {
    async isHidden(subdomain) {
      if (typeof subdomain !== "string" || PREVIEW.test(subdomain)) return false; // previews have no deployment row
      const hit = cache.get(subdomain);
      if (hit && now() - hit.at < ttlMs) return hit.hidden;
      let hidden = false;
      try {
        const r = await read(subdomain);
        hidden = !!r && !r.error && r.hidden === true;
      } catch {
        hidden = false;
      }
      if (cache.size >= maxEntries) cache.clear();
      cache.set(subdomain, { hidden, at: now() });
      return hidden;
    },
  };
}

/**
 * Puts the bar (or, hidden, only the Report link) into a page, before </body> or at the end. With hideBar false this is exactly what the
 * server did before the control existed: the AdSense block when that mode is configured, otherwise the VibeBuild bar.
 */
export function injectPromo(html, { mode, subdomain, adsenseScript, hideBar = false }) {
  const script = hideBar ? promoReportOnlyScript() : (mode === "adsense" && adsenseScript) ? adsenseScript : promoScript(subdomain);
  if (html.includes("</body>")) {
    return html.replace("</body>", script + "</body>");
  }
  return html + script;
}
