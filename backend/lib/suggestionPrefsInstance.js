import { supabase } from '../config/database.js';
import { createSuggestionPrefs } from './suggestionPrefs.js';

export const suggestionPrefs = createSuggestionPrefs({ client: supabase });
