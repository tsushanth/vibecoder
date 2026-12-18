// Next-step suggestions after a build or a change: up to 3 things the person can tap to ask for next.
//
// No model call and no cost: the ideas come from a closed list, chosen by what the finished app is (a game, a tracker, a site, ...) and
// what it already has, read from the files with plain pattern checks. Every idea is something the platform can build today (web apps that
// run in a browser; no payments, accounts or notifications are suggested, and no idea says anything about earnings).
//
// Off unless NEXT_STEPS_ENABLED is exactly "true"; the API asks per request (body.nextSteps === true) and only for clients that can show them.
// Never throws: any failure gives no suggestions, and a build is never slower or failed because of them.
//
// The `text` of every idea is also kept, word for word, in the Android strings (nxt_idea_<id>) and the website messages
// (create.nextSteps.ideas.<id>) so a client can show it in the person's language; the test pins the list.

export const nextStepsOn = (env = process.env) => env.NEXT_STEPS_ENABLED === 'true';

export const MAX_NEXT_STEPS = 3;

/** id -> { label (short), text (the request, one sentence), asked (words in the person's own request that mean they just asked for it) } */
export const IDEAS = Object.freeze({
    dark_mode: { label: 'Add a dark mode', text: 'Add a dark mode with a switch that remembers my choice', asked: /\b(dark|night|theme)/i },
    save_here: { label: 'Keep my entries here', text: 'Save my entries on this device so they are still here next time', asked: /\b(save|saved|saving|persist|remember|storage)\b/i },
    export_csv: { label: 'Export to CSV', text: 'Let me export my entries to a CSV file', asked: /\b(csv|export|download|spreadsheet|excel)\b/i },
    chart: { label: 'Add a chart', text: 'Add a chart of my entries over time', asked: /\b(chart|graph|plot|visuali[sz])/i },
    search: { label: 'Add search and filters', text: 'Add a search box and filters to the list', asked: /\b(search|filter|find|sort)/i },
    edit_delete: { label: 'Edit and delete entries', text: 'Let me edit and delete entries', asked: /\b(edit|delete|remove|change an? (entry|item))/i },
    categories: { label: 'Add categories', text: 'Let me sort entries into categories', asked: /\b(categor|tags?\b|label|group)/i },
    stats: { label: 'Show totals and streaks', text: 'Show totals, averages and streaks', asked: /\b(stat|total|average|streak|summary)/i },
    goal: { label: 'Set a goal', text: 'Let me set a goal and show my progress', asked: /\b(goal|target|progress)/i },
    sound: { label: 'Add sound effects', text: 'Add sound effects with a mute button', asked: /\b(sound|audio|music|noise|beep)/i },
    best_score: { label: 'Keep my best score', text: 'Keep my best score on this device', asked: /\b(best|high.?score|record)/i },
    levels: { label: 'Add levels', text: 'Add easy, medium and hard levels', asked: /\b(level|difficult|easy|hard)/i },
    touch_controls: { label: 'Add touch controls', text: 'Add on-screen touch controls', asked: /\b(touch|swipe|tap|on-?screen|mobile controls?)/i },
    pause: { label: 'Add a pause button', text: 'Add a pause button', asked: /\b(pause)/i },
    share: { label: 'Add a share button', text: 'Add a button to share my result', asked: /\b(share|sharing)/i },
    mobile: { label: 'Fit small screens', text: 'Make the layout fit small phone screens better', asked: /\b(mobile|phone|responsive|small screen|layout)/i },
    animations: { label: 'Add animations', text: 'Add smooth animations', asked: /\b(animat|transition|motion)/i },
    print: { label: 'Add a print button', text: 'Add a print button with a clean layout', asked: /\b(print|pdf)/i },
    undo: { label: 'Add undo', text: 'Add an undo button', asked: /\b(undo|revert)/i },
    settings: { label: 'Add settings', text: 'Let me change the settings, like times and colors', asked: /\b(setting|option|preference|custom)/i },
    contact: { label: 'Add a contact button', text: 'Add a button that opens my email app to contact me', asked: /\b(contact|e-?mail|mailto)/i },
    faq: { label: 'Add questions and answers', text: 'Add a questions and answers section', asked: /\b(faq|questions? and answers?|q&a)/i },
    colors: { label: 'Pick the accent color', text: 'Let me pick the accent color', asked: /\b(colou?r|accent|palette)/i },
    reset: { label: 'Add a reset button', text: 'Add a reset button that asks before clearing', asked: /\b(reset|clear)/i },
    quiz_more: { label: 'More questions and a score screen', text: 'Add more questions and a final score screen', asked: /\b(more questions|score screen|results? screen|final score)/i },
});

/** What the app already has, from its files. Each test reads the lower-cased source of the app's own files. */
const HAS = {
    dark_mode: (s, f) => /prefers-color-scheme|data-theme|dark-?mode|theme-dark|\.dark\b|classlist\.(toggle|add)\(['"](dark|night)|toggletheme|themetoggle/.test(s) || f.darkBase,
    save_here: (s) => /localstorage|sessionstorage|indexeddb|vibe\.db|vibe\.schema|vibe\.auth/.test(s),
    export_csv: (s) => /\.csv|text\/csv|download\s*=|createobjecturl|\bnew blob\(|export/.test(s),
    chart: (s) => /chart|<canvas[^>]*(graph|plot)|<svg[^>]*(graph|plot)|\bgraph\b|sparkline/.test(s),
    search: (s) => /type=["']search|search|filter/.test(s),
    edit_delete: (s) => /(delete|remove|trash|splice)/.test(s) && /edit/.test(s),
    categories: (s) => /categor|\btags?\b/.test(s),
    stats: (s) => /average|\bavg\b|streak|statistic|\bstats\b|summary/.test(s),
    goal: (s) => /\bgoal|\btarget\b|progress/.test(s),
    sound: (s) => /new audio\(|audiocontext|<audio|\.play\(\)/.test(s),
    best_score: (s) => /best|high.?score|highscore/.test(s),
    levels: (s) => /\blevel|difficulty|\beasy\b|\bhard\b/.test(s),
    touch_controls: (s) => /touchstart|touchmove|touchend|pointerdown|ontouch|touch-action/.test(s),
    pause: (s) => /pause/.test(s),
    share: (s) => /navigator\.share|\bshare\b/.test(s),
    mobile: (s) => /name=["']viewport/.test(s) && /@media|clamp\(|minmax\(|flex-wrap|auto-fit|auto-fill/.test(s),
    animations: (s) => /@keyframes|animation\s*:|transition\s*:/.test(s),
    print: (s) => /window\.print|@media print/.test(s),
    undo: (s) => /undo/.test(s),
    settings: (s) => /settings|preferences|\boptions\b/.test(s),
    contact: (s) => /mailto:/.test(s),
    faq: (s) => /\bfaq\b|accordion|<details/.test(s),
    colors: (s) => /type=["']color|accent-?colou?r|picker/.test(s),
    reset: (s) => /reset|clear all|clearall/.test(s),
    quiz_more: () => false,
};

/** Ideas to try for each kind of app, best first. A kind lists only ideas that make sense for it. */
const BY_KIND = {
    budget: ['chart', 'export_csv', 'categories', 'goal', 'search', 'edit_delete', 'stats', 'save_here', 'dark_mode', 'mobile'],
    tracker: ['stats', 'save_here', 'edit_delete', 'search', 'categories', 'export_csv', 'goal', 'chart', 'dark_mode', 'undo', 'mobile'],
    game: ['best_score', 'levels', 'sound', 'touch_controls', 'pause', 'share', 'animations', 'mobile', 'dark_mode'],
    quiz: ['quiz_more', 'best_score', 'share', 'levels', 'sound', 'animations', 'dark_mode', 'mobile'],
    timer: ['settings', 'sound', 'stats', 'save_here', 'dark_mode', 'colors', 'mobile'],
    site: ['contact', 'faq', 'animations', 'dark_mode', 'mobile', 'colors', 'print'],
    tool: ['save_here', 'dark_mode', 'undo', 'print', 'share', 'colors', 'mobile', 'animations'],
    other: ['dark_mode', 'mobile', 'animations', 'share', 'print', 'colors'],
};

// The kind of app, from the person's own words and the files. First match wins; a game or quiz is told apart from a tracker by the page itself.
const KIND_WORDS = [
    ['quiz', /\b(quiz|trivia|flash ?cards?|questions? game)\b/],
    ['game', /\b(game|snake|tetris|pong|puzzle|arcade|platformer|memory match|tic.?tac|wordle|minesweeper|2048|shooter|racing|jump|lives|enemy)\b/],
    ['timer', /\b(timer|pomodoro|stopwatch|countdown|alarm clock)\b/],
    ['budget', /\b(budget|expense|spending|savings|invoice|finance|money tracker|bills?)\b/],
    ['tracker', /\b(track|habit|journal|diary|workout|mood|log\b|to-?do|task|checklist|notes?\b|reading list|planner|inventory|collection|list\b)/],
    ['site', /\b(landing|portfolio|website|web ?site|restaurant|cafe|salon|bakery|shop page|menu|about us|hero|homepage|business|wedding|resume|cv)\b/],
    ['tool', /\b(calculator|converter|generator|picker|translator|counter|checker|formatter|tool|compare|estimator)\b/],
];

const OWN_FILE = (p) => !/(^|\/)(vibe|vibedata)(\.[a-z]+)*\.js$|(^|\/)vendor\/|node_modules|\.min\./i.test(p);
const SOURCE_CAP = 400000;

function darkBase(css) {
    // the first colour of the page background: dark when its brightness is low
    const m = /(?:body|html|:root)[^{}]*\{[^}]*?(?:background(?:-color)?|--(?:bg|background)[a-z-]*)\s*:\s*[^;}]*?(#[0-9a-f]{6}|#[0-9a-f]{3}\b|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+)/i.exec(css);
    if (!m) return false;
    let r; let g; let b;
    const c = m[1];
    if (c[0] === '#') {
        const h = c.length === 4 ? [...c.slice(1)].map((x) => x + x).join('') : c.slice(1);
        [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    } else {
        [r, g, b] = c.replace(/rgba?\(/i, '').split(',').map((x) => parseInt(x, 10));
    }
    if ([r, g, b].some((n) => !Number.isFinite(n))) return false;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.35;
}

/** The kind of app: 'game' | 'quiz' | 'timer' | 'budget' | 'tracker' | 'site' | 'tool' | 'other'. */
export function kindOf(request, source) {
    const words = String(request || '').toLowerCase();
    for (const [kind, rx] of KIND_WORDS) if (rx.test(words)) return kind;
    // nothing in the request that says it (a change such as "make the button bigger"): read the app
    if (/requestanimationframe|<canvas/.test(source) && /score|lives|keydown/.test(source)) return 'game';
    if (/\bquiz\b|correct answer/.test(source)) return 'quiz';
    for (const [kind, rx] of KIND_WORDS) if (rx.test(source.slice(0, 20000))) return kind;
    return 'other';
}

/**
 * [{ id, label, prompt }] for the app in `files` (path -> text), at most `max`. `request` is the person's own words for this build or change.
 * `exclude`: idea ids to leave out (ones already shown for this app, e.g. in an earlier notification).
 */
export function suggestNextSteps({ files, request = '', max = MAX_NEXT_STEPS, exclude = [] } = {}) {
    const own = Object.entries(files || {}).filter(([p, c]) => OWN_FILE(p) && typeof c === 'string' && /\.(html?|css|js|mjs|json|svg)$/i.test(p));
    const source = own.map(([, c]) => c).join('\n').slice(0, SOURCE_CAP).toLowerCase();
    if (!source.trim()) return [];
    const css = own.filter(([p]) => /\.(css|html?)$/i.test(p)).map(([, c]) => c).join('\n').slice(0, SOURCE_CAP);
    const facts = { darkBase: darkBase(css) };
    const kind = kindOf(request, source);
    const said = String(request || '');
    const picked = [];
    for (const id of [...BY_KIND[kind], ...BY_KIND.other]) {
        if (picked.length >= max) break;
        if (picked.includes(id) || !IDEAS[id]) continue;
        if (exclude.includes(id)) continue; // shown before
        if (HAS[id](source, facts)) continue; // the app already has it
        if (said && IDEAS[id].asked.test(said)) continue; // the person just asked for it
        picked.push(id);
    }
    return picked.map((id) => ({ id, label: IDEAS[id].label, prompt: IDEAS[id].text }));
}

const firstSentence = (s) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    const m = /^.*?[.!?。！？](?=\s|$)/.exec(t);
    return m ? m[0] : t;
};

/** One plain line from the model's own notes (what changed, what was not checked), or undefined. Words stay in the person's language. */
export function summaryFromNotes(notes, max = 240) {
    if (!notes || typeof notes !== 'object' || notes.unchanged === true) return undefined;
    const line = [firstSentence(notes.changed), firstSentence(notes.unchecked)].filter(Boolean).join(' ');
    if (!line) return undefined;
    const chars = Array.from(line);
    return chars.length <= max ? line : `${chars.slice(0, max - 1).join('')}…`;
}

/**
 * What goes into a result next to `notes`: { nextSteps?, summary? }. Empty when the switch is off, the API did not ask, nothing fits, or
 * anything at all goes wrong.
 */
export function nextStepsFor({ on, requested, files, request, notes, maxMs = 250, now = Date.now } = {}) {
    if (!on || requested !== true) return {};
    try {
        const t0 = now();
        const nextSteps = suggestNextSteps({ files, request });
        if (now() - t0 > maxMs) return {}; // it is pure and fast; a slow answer means something is wrong, so show nothing
        const summary = summaryFromNotes(notes);
        return { ...(nextSteps.length && { nextSteps }), ...(nextSteps.length && summary && { summary }) };
    } catch {
        return {};
    }
}
