// Creator control over the "Built with VibeBuild" bar on a published app.
//
//   VIBEBUILD_PROMO_BAR_CONTROL unset, or anything but an on-word -> OFF: the bar is on every published page, as before; the setting
//                                                                  endpoint answers 404 and the deploy responses carry no new fields.
//   VIBEBUILD_PROMO_BAR_CONTROL=1 (also true / on / yes)         -> ON: a creator can hide the bar for their own app (stored per
//                                                                  project on its deployment row). The default stays "shown".
//
// The deploy server reads the same switch (same name) and the stored value; see deploy-server/promoBarPolicy.js.

const ON_WORDS = new Set(['1', 'true', 'on', 'yes']);

export function promoBarControlEnabled(env = process.env) {
    const v = env.VIBEBUILD_PROMO_BAR_CONTROL;
    if (v === undefined || v === null) return false;
    return ON_WORDS.has(String(v).trim().toLowerCase());
}

/** @returns {{ hidden: boolean } | { error: string }} */
export function parsePromoBarBody(body) {
    const hidden = body?.hidden;
    if (typeof hidden !== 'boolean') return { error: 'hidden (boolean) is required' };
    return { hidden };
}
