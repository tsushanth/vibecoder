// Third-party leaderboards. The base rules used to REQUIRE one for every game (puzzleverseai.com): 3 of 4 non-English quizzes in the
// 2026-11-28 pilot posted userName and userId to it, from apps that never mentioned a leaderboard. It is now off by default.
const ASKED = /leaderboard|scoreboard|ranking|clasificaci|tabla de (?:posiciones|puntuaci)|classifica|peringkat|s[ıi]ralama|liderlik|لوحة|متصدر|ترتيب|लीडरबोर्ड|रैंकिंग|排行榜|ランキング|랭킹|рейтинг|таблиц/i;
const THIRD_PARTY = /puzzleverseai\.com|\/api\/leaderboard\b/i;
const URL_IDENTITY = /\.get\(\s*['"](?:userName|userId)['"]\s*\)/;
const OPT_IN_BOX = /type\s*=\s*["']?checkbox/i;

export function leaderboardAdvisories(files, { prompt = '' } = {}) {
    const text = Object.entries(files).filter(([p]) => /\.(html?|js|mjs)$/i.test(p)).map(([, c]) => String(c)).join('\n');
    const out = [];
    const calls = THIRD_PARTY.test(text);
    if (calls && !ASKED.test(String(prompt))) {
        out.push('The app posts scores to a third-party leaderboard, but the request did not ask for one. Remove the leaderboard request completely and keep scores in localStorage only; never send a name or user id anywhere.');
    } else if (calls && !OPT_IN_BOX.test(text)) {
        out.push('The online leaderboard must be opt-in: add an unchecked checkbox (labelled in the app\'s language, with one line saying the nickname and score go to a third-party service) and call the leaderboard only after it is checked, with a nickname the player typed.');
    }
    if (URL_IDENTITY.test(text)) out.push('The app reads userName or userId from the page address. Remove that: apps must not send or show identity data taken from the URL.');
    return out;
}
