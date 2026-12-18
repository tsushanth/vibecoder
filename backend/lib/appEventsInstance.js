// The app's event recorder, bound to the service-role database client.
// Under NODE_ENV=test nothing is written unless APP_EVENTS_TEST is set, so unrelated tests never touch a database.
import { supabase } from '../config/database.js';
import { createAppEvents } from './appEvents.js';
import { createBuildEvents } from './buildEvents.js';
import { personalFailures } from './personalFailures.js';
import { createGrowth } from './growth.js';
import { createInternalMatcher } from './internalAccounts.js';

const enabled = () => process.env.APP_EVENTS_ENABLED !== 'false' && (process.env.NODE_ENV !== 'test' || !!process.env.APP_EVENTS_TEST);

// Growth signals (locale, coarse country, prompt language, internal accounts, activation milestones). The event recorder asks it
// for each person's context, and it emits milestones through the recorder, so the two are created together.
export const internalAccounts = createInternalMatcher({ env: process.env, getClient: () => supabase });
export const growth = createGrowth({ getClient: () => supabase, emit: (event, opts) => appEvents.emit(event, opts), matcher: internalAccounts });
const recorder = createAppEvents({ getClient: () => supabase, enabled, enrich: (userId) => growth.enrichProps(userId) });
export const appEvents = {
    ...recorder,
    emit(event, fields) {
        try { personalFailures.fromEvent(event, fields); } catch { /* an event must never break its caller */ }
        return recorder.emit(event, fields);
    },
};
export const buildEvents = createBuildEvents({ emit: appEvents.emit, getClient: () => supabase, projectContext: (id) => growth.projectContext(id), readyMilestones: (a) => growth.readyMilestones(a) });
export { sourceFromRequest, channelFromRequest } from './appEvents.js';
