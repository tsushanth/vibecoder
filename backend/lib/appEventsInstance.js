// The app's event recorder, bound to the service-role database client.
// Under NODE_ENV=test nothing is written unless APP_EVENTS_TEST is set, so unrelated tests never touch a database.
import { supabase } from '../config/database.js';
import { createAppEvents } from './appEvents.js';
import { createBuildEvents } from './buildEvents.js';
import { personalFailures } from './personalFailures.js';

const enabled = () => process.env.APP_EVENTS_ENABLED !== 'false' && (process.env.NODE_ENV !== 'test' || !!process.env.APP_EVENTS_TEST);

const recorder = createAppEvents({ getClient: () => supabase, enabled });
export const appEvents = {
    ...recorder,
    emit(event, fields) {
        try { personalFailures.fromEvent(event, fields); } catch { /* an event must never break its caller */ }
        return recorder.emit(event, fields);
    },
};
export const buildEvents = createBuildEvents({ emit: appEvents.emit, getClient: () => supabase });
export { sourceFromRequest, channelFromRequest } from './appEvents.js';
