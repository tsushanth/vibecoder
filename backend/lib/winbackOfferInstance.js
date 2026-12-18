// The process-wide win-back offer service (lib/winbackOffer.js) bound to this API's service-role client and internal-account list.
import { supabase } from '../config/database.js';
import { internalAccounts } from './appEventsInstance.js';
import { createWinbackOffer } from './winbackOffer.js';

export const winbackOffer = createWinbackOffer({ getClient: () => supabase, isInternal: (who) => internalAccounts.isInternal(who) });
