// Which language and script a build prompt is written in, decided locally with no model call and no network.
//
//   detectPromptLanguage("Quiero una app para mi gimnasio")  ->  { lang: 'es', script: 'latin', confidence: 'high' }
//
// Only the two short codes this returns are ever stored (projects.prompt_lang / prompt_script, and the same two props on usage
// events). The prompt text is read here and not kept.
//
// How it decides:
//   1. Script: the Unicode script with the most letters (\p{Script=...}), so "Cyrillic", "Arabic", "Devanagari", "CJK" and the
//      other non-Latin scripts are exact, however short the prompt is.
//   2. Language inside a script. Most non-Latin scripts map to one language (Greek, Hebrew, Thai, Hangul...). Where several
//      languages share a script (Cyrillic, Arabic, Devanagari, Han/kana) distinctive letters decide, with a safe default
//      (Russian, Arabic, Hindi, Chinese). Latin is the hard case: a small stopword plus distinctive-letter model.
//   3. When the evidence is thin the language is 'und' (undetermined). A short Latin prompt such as "snake game" has no
//      evidence for any language, and calling it English would be a guess, so it stays 'und'. The script is still known.
//
// Limits (measured on test/unit/promptLanguage.test.mjs, which is not a benchmark):
//   - Latin prompts under about 4 words are often 'und'. Languages that share most words (Spanish and Portuguese, Danish and
//     Norwegian, Indonesian and Malay) can be confused; Malay is reported as 'id', Norwegian is not modelled.
//   - Devanagari is reported as 'hi' (Marathi only when its letter is present, Nepali is not told apart).
//   - Han without kana or Hangul is 'zh', so Japanese written only in kanji is counted as Chinese.
//   - Code-mixed prompts get the language of the dominant script, and of the words the model knows.

const SCRIPT_TESTS = [
    ['latin', /\p{Script=Latin}/gu],
    ['cyrillic', /\p{Script=Cyrillic}/gu],
    ['arabic', /\p{Script=Arabic}/gu],
    ['hebrew', /\p{Script=Hebrew}/gu],
    ['devanagari', /\p{Script=Devanagari}/gu],
    ['bengali', /\p{Script=Bengali}/gu],
    ['gurmukhi', /\p{Script=Gurmukhi}/gu],
    ['gujarati', /\p{Script=Gujarati}/gu],
    ['tamil', /\p{Script=Tamil}/gu],
    ['telugu', /\p{Script=Telugu}/gu],
    ['kannada', /\p{Script=Kannada}/gu],
    ['malayalam', /\p{Script=Malayalam}/gu],
    ['thai', /\p{Script=Thai}/gu],
    ['khmer', /\p{Script=Khmer}/gu],
    ['myanmar', /\p{Script=Myanmar}/gu],
    ['georgian', /\p{Script=Georgian}/gu],
    ['armenian', /\p{Script=Armenian}/gu],
    ['ethiopic', /\p{Script=Ethiopic}/gu],
    ['greek', /\p{Script=Greek}/gu],
];
const HAN = /\p{Script=Han}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HANGUL = /\p{Script=Hangul}/gu;
const ANY_LETTER = /\p{L}/gu;

/** Every value `script` can take (the closed list the event validator uses). 'cjk' = Han, kana and Hangul together. */
export const PROMPT_SCRIPTS = Object.freeze([
    'latin', 'cyrillic', 'arabic', 'hebrew', 'devanagari', 'bengali', 'gurmukhi', 'gujarati', 'tamil', 'telugu', 'kannada',
    'malayalam', 'thai', 'khmer', 'myanmar', 'georgian', 'armenian', 'ethiopic', 'greek', 'cjk', 'other', 'none',
]);

const SINGLE_LANGUAGE = {
    greek: 'el', hebrew: 'he', thai: 'th', khmer: 'km', myanmar: 'my', georgian: 'ka', armenian: 'hy', ethiopic: 'am',
    bengali: 'bn', tamil: 'ta', telugu: 'te', gujarati: 'gu', kannada: 'kn', malayalam: 'ml', gurmukhi: 'pa',
};

const count = (text, re) => (text.match(re) || []).length;

/** The dominant script of the letters in `text`: one of PROMPT_SCRIPTS. 'none' when there is no letter at all. */
export function detectScript(text) {
    const t = typeof text === 'string' ? text : '';
    if (!count(t, ANY_LETTER)) return { script: 'none', counts: {} };
    const counts = { cjk: count(t, HAN) + count(t, KANA) + count(t, HANGUL) };
    for (const [name, re] of SCRIPT_TESTS) counts[name] = count(t, re);
    let best = 'other';
    let bestN = 0;
    for (const [name, n] of Object.entries(counts)) if (n > bestN) { best = name; bestN = n; }
    return { script: bestN > 0 ? best : 'other', counts: { ...counts, han: count(t, HAN), kana: count(t, KANA), hangul: count(t, HANGUL) } };
}

function cyrillicLanguage(t) {
    if (/[ўЎ]/u.test(t)) return 'be';
    if (/[їЇєЄґҐ]/u.test(t)) return 'uk';
    if (/[ђЂћЋљЉњЊџЏ]/u.test(t)) return 'sr';
    if (/[ѓЃќЌѕЅ]/u.test(t)) return 'mk';
    if (/[әӘғҒқҚңҢұҰһҺ]/u.test(t)) return 'kk';
    if (/[өӨүҮ]/u.test(t)) return 'mn';
    const hasRussianOnly = /[ыЫэЭёЁ]/u.test(t);
    if (!hasRussianOnly && /[іІ]/u.test(t)) return 'uk';
    if (!hasRussianOnly && /[ъЪ]/u.test(t)) return 'bg';
    return 'ru';
}

function arabicLanguage(t) {
    if (/[ٹڈڑںےھٹڈ]/u.test(t)) return 'ur';
    if (/[ټډړږښڼ]/u.test(t)) return 'ps';
    if (/[پچژگکی]/u.test(t)) return 'fa';
    return 'ar';
}

// ----- Latin ---------------------------------------------------------------------------------------------------------------
// Common function words plus the handful of app-request words people actually type ("quiero", "créer", "ich möchte"). A word
// that two languages share counts for both; the margin rule below turns a near tie into 'und'.
const STOPWORDS = {
    en: 'the and with for that this my me i is are it to of in on want need make build create simple like please which should can what who your our their app apps tracker calculator website game list manager planner an some each every any will would could using use also just then have has be by from about new add show track tracks display allow lets where when',
    es: 'el la los las un una unos unas de del para con por que es en y mi mis quiero necesito crear hacer hazme haz aplicación aplicacion juego sitio web como más pero sin sobre cuando donde también',
    pt: 'o a os as um uma uns umas de do da dos das para com por que é em e meu minha meus quero preciso criar fazer faça aplicativo jogo site como mais mas sem sobre quando onde também não',
    fr: 'le la les un une des du de pour avec que qui est en et mon ma mes je veux besoin créer faire fais application jeu site comme plus mais sans sur quand où aussi pas très',
    de: 'der die das ein eine einen und mit für ich möchte brauche erstellen machen mach bitte spiel seite wie mehr aber ohne über wenn wo auch nicht sehr mein meine ist sind zu von im',
    it: 'il lo la le gli un una uno di del della per con che è e mio mia miei voglio ho bisogno creare fare fammi applicazione gioco sito come più ma senza su quando dove anche non molto',
    nl: 'de het een en van voor met dat is mijn ik wil heb nodig maken maak toepassing spel website zoals meer maar zonder over wanneer waar ook niet heel te op',
    id: 'yang dan untuk dengan saya aku ingin mau buat membuat buatkan aplikasi permainan game situs seperti lebih tapi tanpa tentang kapan dimana juga tidak sangat dari ini itu di ke bisa',
    tr: 'bir ve için ile ben istiyorum lazım yapmak yap yapın uygulama oyun site gibi daha ama olmadan hakkında ne zaman nerede ayrıca değil çok bu şu benim',
    pl: 'i w na z dla że jest mój moja chcę potrzebuję stworzyć zrobić zrób aplikację aplikacja gra strona jak więcej ale bez o kiedy gdzie też nie bardzo to się do',
    ro: 'și în pe cu pentru că este vreau am nevoie crea face fă aplicație aplicatie joc site ca mai dar fără despre când unde și nu foarte un o de la',
    sv: 'och att det är en ett för med jag vill behöver skapa göra gör app spel sida som mer men utan om när var också inte mycket min mitt av på',
    da: 'og at det er en et for med jeg vil har brug skabe lave lav spil side som mere men uden om hvornår hvor også ikke meget min mit af på til',
    fi: 'ja on että minä haluan tarvitsen luoda tehdä tee sovellus peli sivu kuten enemmän mutta ilman noin milloin missä myös ei erittäin minun',
    cs: 'a v na s pro že je můj moje chci potřebuji vytvořit udělat aplikaci aplikace hra stránka jako více ale bez o kdy kde také ne velmi se to',
    hu: 'és a az egy hogy nem van szeretnék kell készíteni csinálj alkalmazás játék oldal mint több de nélkül mikor hol is nagyon az én',
    vi: 'tôi muốn cần tạo làm ứng dụng trò chơi trang web như hơn nhưng không về khi nào ở đâu cũng rất của một và cho với là',
    sw: 'na ya wa kwa ni mimi nataka nahitaji kutengeneza programu mchezo tovuti kama zaidi lakini bila kuhusu lini wapi pia si sana yangu',
    tl: 'ang ng sa na at ako gusto kailangan gumawa laro app para sa mas pero walang tungkol kailan saan din hindi napaka aking ko mo',
};
const WORD_SETS = Object.fromEntries(Object.entries(STOPWORDS).map(([lang, words]) => [lang, new Set(words.split(/\s+/))]));

// Letters that point at a language (score added once per prompt per group, not per occurrence, so one stray character cannot win).
const LETTER_HINTS = [
    ['es', /[ñ¿¡]/u, 3],
    ['pt', /[ãõ]/u, 3],
    ['pt', /ç/u, 1], ['fr', /ç/u, 1], ['tr', /ç/u, 1],
    ['fr', /[œàâêîôûèù]/u, 1],
    ['de', /ß/u, 3], ['de', /[äöü]/u, 1], ['sv', /[åäö]/u, 1], ['fi', /[äö]/u, 1], ['hu', /[öü]/u, 1], ['tr', /[öü]/u, 1],
    ['tr', /[ğışİ]/u, 3],
    ['pl', /[łąęńśźżć]/u, 3],
    ['ro', /[ășț]/u, 3],
    ['cs', /[řěůďťň]/u, 3],
    ['hu', /[őű]/u, 3],
    ['da', /[øæ]/u, 2], ['sv', /å/u, 2],
    ['vi', /[ạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹđươ]/u, 4],
];

const MIN_SCORE = 2;
const MIN_MARGIN = 1;

function latinLanguage(text) {
    const lower = text.toLowerCase();
    const tokens = lower.match(/\p{L}+(?:'\p{L}+)?/gu) || [];
    const score = {};
    for (const lang of Object.keys(WORD_SETS)) score[lang] = 0;
    for (const tok of tokens) {
        for (const [lang, set] of Object.entries(WORD_SETS)) if (set.has(tok)) score[lang] += 1;
    }
    for (const [lang, re, weight] of LETTER_HINTS) if (re.test(lower)) score[lang] += weight;
    const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
    const [topLang, top] = ranked[0];
    const second = ranked[1][1];
    if (top < MIN_SCORE || top - second < MIN_MARGIN) return { lang: 'und', confidence: 'low' };
    return { lang: topLang, confidence: top >= 4 && top - second >= 2 ? 'high' : 'low' };
}

/**
 * @param {unknown} text the prompt (any length; only the first 2000 characters are read)
 * @returns {{ lang: string, script: string, confidence: 'high'|'low' }} lang is an ISO 639-1 code, or 'und'; never throws.
 */
export function detectPromptLanguage(text) {
    try {
        const t = typeof text === 'string' ? text.slice(0, 2000) : '';
        const { script, counts } = detectScript(t);
        if (script === 'none' || script === 'other') return { lang: 'und', script, confidence: 'low' };
        if (script === 'cjk') {
            if (counts.kana > 0) return { lang: 'ja', script, confidence: 'high' };
            if (counts.hangul > 0) return { lang: 'ko', script, confidence: 'high' };
            return { lang: 'zh', script, confidence: 'high' };
        }
        if (script === 'cyrillic') return { lang: cyrillicLanguage(t), script, confidence: 'high' };
        if (script === 'arabic') return { lang: arabicLanguage(t), script, confidence: 'high' };
        if (script === 'devanagari') return { lang: /ळ/u.test(t) ? 'mr' : 'hi', script, confidence: 'high' };
        if (SINGLE_LANGUAGE[script]) return { lang: SINGLE_LANGUAGE[script], script, confidence: 'high' };
        if (script === 'latin') return { ...latinLanguage(t), script };
        return { lang: 'und', script, confidence: 'low' };
    } catch {
        return { lang: 'und', script: 'other', confidence: 'low' };
    }
}

/** The two values to store on a project: { prompt_lang, prompt_script }. */
export function promptTags(text) {
    const { lang, script } = detectPromptLanguage(text);
    return { prompt_lang: lang, prompt_script: script };
}
