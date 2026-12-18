// Whether POST /api/subscriptions/create-checkout may sell Pro while all-free mode is on (lib/allFree.js).
//
// While VIBEBUILD_ALL_FREE is on, checkout stays closed (409) as before, with ONE exception: feature 'autopilot' when the Autopilot Pro
// gate is on (AUTOPILOT_PRO_GATE, lib/autopilot.js). Autopilot is then the only paid thing, so its card can sell Pro. That path takes the
// account from the verified access token only (never the body) and always sells the 'pro' price. With the gate unset nothing changes.
import { autopilotConfig } from './autopilot.js';

/**
 * @returns {{ open: false } | { open: true, autopilot: boolean }}
 */
export function checkoutDecision({ allFree, feature, env = process.env }) {
    if (!allFree) return { open: true, autopilot: false };
    if (feature === 'autopilot' && autopilotConfig(env).proGate) return { open: true, autopilot: true };
    return { open: false };
}
