// The return mail service bound to the service-role database client and the usage-event recorder. Importing it sends nothing:
// the service stays off unless RETURN_MAIL_MODE says otherwise (see services/returnMail.js).
import { supabase } from '../config/database.js';
import { appEvents } from '../lib/appEventsInstance.js';
import { createReturnMail } from './returnMail.js';

export const returnMail = createReturnMail({ client: supabase, emit: appEvents.emit });
