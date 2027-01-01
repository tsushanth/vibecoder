// Explore categories, shared by the Explore list and its tests.

/** Client-side categories, the same words and rules as Android's ui/browse/ProjectCategory.kt. */
export const CATEGORIES = ['all', 'games', 'tools', 'sites', 'trackers'] as const;
export type Category = (typeof CATEGORIES)[number];

const gameWords = ['game', 'quiz', 'trivia', 'puzzle', 'snake', 'tetris', 'arcade', 'platformer', 'shooter', 'chess', 'simulator', 'multiplayer', 'runner', 'surfers', 'flappy', '2048', 'sudoku', 'wordle', 'tic tac toe', 'tic-tac-toe', 'memory match', 'لعبة', 'игра', 'jeu', 'jouer', 'juego', 'jugar', 'gioco', 'giocare', 'jogo', 'jogar', 'rompecabezas', 'casse-tete', 'casse-tête'];
const trackerWords = ['tracker', 'tracking', 'todo', 'to-do', 'to do', 'habit', 'budget', 'expense', 'journal', 'planner', 'checklist', 'diary', 'suivi', 'suivre', 'depenses', 'dépenses', 'habitude', 'tâches', 'taches', 'liste de', 'seguimiento', 'rastreador', 'gastos', 'hábito', 'habito', 'tareas', 'presupuesto', 'traccia', 'spese', 'abitudini', 'attività', 'compiti', 'bilancio', 'rastreio', 'despesas', 'hábitos', 'tarefas', 'orçamento', 'orcamento', 'diário'];
const siteWords = ['website', 'web site', 'landing', 'portfolio', 'blog', 'homepage', 'home page', 'site', 'restaurant', 'shop', 'store', 'business page', 'personal page', 'resume', 'cv', 'site web', 'site vitrine', 'boutique', 'sitio web', 'página web', 'pagina web', 'tienda', 'sito web', 'negozio', 'loja', 'página', 'cardápio'];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// whole words with an optional plural s/x, so "jeu" does not hit "jeune" and "store" does not hit "restore".
// The left edge is "start of text or a non-letter/digit", not a lookbehind: Safari before 16.4 cannot parse lookbehind
// and the whole page failed to load there ("invalid group specifier name"). Only .test() is used, so consuming the
// character before the word is harmless.
export const wordRe = (words: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words.map(esc).join('|')})[sx]?(?![\\p{L}\\p{N}])`, 'u');
const gameRe = wordRe(gameWords);
const trackerRe = wordRe(trackerWords);
const siteRe = wordRe(siteWords);

export function classifyProject(p: { title: string; description?: string | null }): Exclude<Category, 'all'> {
  const text = `${p.title} ${p.description ?? ''}`.toLowerCase();
  if (gameRe.test(text)) return 'games';
  if (trackerRe.test(text)) return 'trackers';
  if (siteRe.test(text)) return 'sites';
  return 'tools';
}
