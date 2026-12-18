// The process-wide Autopilot service (lib/autopilot.js) wired to this API's database, budget, model accounting and events.
import { supabase } from '../config/database.js';
import { costGuard } from './costGuard.js';
import { recordLlm } from './llmUsageInstance.js';
import { appEvents } from './appEventsInstance.js';
import { getStoredSubscriptionStatus } from '../services/subscriptionService.js';
import { createAutopilot, supabaseAutopilotStore, createLoopbackChanges } from './autopilot.js';

export const autopilotStore = supabaseAutopilotStore(supabase);
// The Pro gate (AUTOPILOT_PRO_GATE=true) reads the PAID plan, not the all-free override: while charging is off the gate stays off.
const isPro = async (userId) => {
    const s = await getStoredSubscriptionStatus(userId);
    return !!s?.success && ['pro', 'team'].includes(s.tier) && s.status !== 'expired';
};
export const autopilot = createAutopilot({ store: autopilotStore, costGuard, changes: createLoopbackChanges(), isPro, recordLlm, events: appEvents });
