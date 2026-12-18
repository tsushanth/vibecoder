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
//   - Han without kana or Hangul is 'zh' only when a Chinese-only character or word is present, else 'und' (kanji-only Japanese abstains).
//   - Hindi/Urdu typed in Latin letters is 'hi-Latn', Bengali 'bn-Latn', unsure South Asian 'und-Latn'.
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

// A non-Latin script that makes up at least this share of all letters decides the script even when Latin letters are more
// numerous: "मुझे एक expense tracker app बनाओ" is Hindi with English nouns, not English.
const MIXED_SHARE = 0.3;

/** The dominant script of the letters in `text`: one of PROMPT_SCRIPTS. 'none' when there is no letter at all. */
export function detectScript(text) {
    const t = typeof text === 'string' ? text : '';
    const letters = count(t, ANY_LETTER);
    if (!letters) return { script: 'none', counts: {} };
    const counts = { cjk: count(t, HAN) + count(t, KANA) + count(t, HANGUL) };
    for (const [name, re] of SCRIPT_TESTS) counts[name] = count(t, re);
    let best = 'other';
    let bestN = 0;
    for (const [name, n] of Object.entries(counts)) if (n > bestN) { best = name; bestN = n; }
    let bestOther = null;
    let bestOtherN = 0;
    for (const [name, n] of Object.entries(counts)) if (name !== 'latin' && n > bestOtherN) { bestOther = name; bestOtherN = n; }
    if (best === 'latin' && bestOther && bestOtherN / letters >= MIXED_SHARE) best = bestOther;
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

// Arabic script: Urdu, Persian and Pashto share most letters with Arabic. Letters only they use decide; for Urdu against Persian,
// which share پ چ ژ گ ک ی, a few common words decide; with neither, the answer is 'und' rather than a guess.
const UR_WORDS = new Set('کی کے کا ہے ہیں کو میں اور ایک سے یہ وہ مجھے میری میرا اپنے لیے لئے بناؤ بنائیں چاہیے چاہئے ایپ گیم سکیں سیکھیں'.split(' '));
const FA_WORDS = new Set('یک برای را که می است و از در این بساز من هزینه‌هایم می‌خواهم وب‌سایت برنامه رستوران'.split(' '));
function arabicLanguage(t) {
    if (/[ٹڈڑںےھہۃ]/u.test(t)) return 'ur';
    if (/[ټډړږښڼ]/u.test(t)) return 'ps';
    if (/[پچژگکی]/u.test(t)) {
        const words = t.split(/[\s،.!?؟]+/);
        let ur = 0; let fa = /‌/u.test(t) ? 2 : 0;
        for (const w of words) { if (UR_WORDS.has(w)) ur++; if (FA_WORDS.has(w)) fa++; }
        if (ur > fa) return 'ur';
        if (fa > ur) return 'fa';
        return 'und';
    }
    return 'ar';
}

// Han with no kana or Hangul is Chinese or Japanese kanji, and most everyday kanji are shared (在 不 要 有 和 他 都 学 件 点 建 遊 的
// 我 是 了...). Chinese is called ONLY on evidence Japanese does not have: a simplified form Japanese writes differently (计 办 项 这
// 们 应 开 记 录 帮 请 给 吗 么 样 单 词 务 设 备 买 订 预 约 询 统 账 户 资 据 图 库 网 页 软 击 创 简 个...), a traditional form
// Japanese writes differently (這 們 應 錄 幫 嗎 麼 樣 學 單 戲 怎...), or a word only Chinese uses (我们, 一个, 没有, 不是, 什么, 可以, 帮我...).
// With none of that the answer is 'und', so a Japanese prompt written entirely in kanji ("在庫管理", "家計簿作成") abstains
// instead of being counted as Chinese.
const ZH_ONLY_CHARS = /[计办项贪戏这个们应开记录帮请给吗么样单词务设备买订预约询统账户资据图库网页软击创简這們應錄幫嗎麼樣學單戲怎]/u;
const ZH_ONLY_WORDS = /我们|我們|我的|你的|一个|一個|没有|沒有|不是|什么|什麼|怎么|可以|想要|做一个|做一個|帮我|幫我|请问|請問|为什么|為什麼/u;
function hanLanguage(t) { return ZH_ONLY_CHARS.test(t) || ZH_ONLY_WORDS.test(t) ? 'zh' : 'und'; }

// ----- Romanised Hindi / Urdu / Bengali ---------------------------------------------------------------------------------------
// People often type South Asian languages in Latin letters ("mujhe ek expense tracker app banao"). Hindi and Urdu are the same
// spoken language in two scripts, so in Latin letters they cannot be told apart: both are reported as 'hi-Latn' ("Hindi/Urdu,
// Latin letters"). Bengali is 'bn-Latn'. When the evidence says "South Asian, Latin letters" but not which, the answer is
// 'und-Latn'. Only words that are not words of any other language we model count as strong; a few common short words count
// only next to a strong one. English loanwords (app, tracker, calculator) never count for or against.
const HI_STRONG = new Set('mujhe mera meri mero apne apna apni aapka aapko aapke kya kaise kyun kyunki nahi nahin liye hai hain yaar bhai sakun sakta sakti sakte chahiye chahie chahta chahti karo karna karne karke kijiye dijiye dukaan dukan kharcha kharche hisab hisaab paise paisa bacchon bachon bacche jisme jismein seekhein seekhna rakhne rakhna likhna likh khelna wala wali wale sirf thoda bahut accha achha naya nayi tumhe tumhara aur lekin abhi'.split(' '));
const BN_STRONG = new Set('amar amader tomar tomader ekta ekti jonno korte korbo kora hobe achhe dokan dokaner khoroch hishab bachchader bacchader shekha sohoj kintu kothay kemon theke niye jeno'.split(' '));
const INDIC_SHARED = new Set('banao bana bano banabo banate'.split(' ')); // Hindi and Bengali both say it
const INDIC_WEAK = new Set('ek ke ki ka ko se mein ya ei ami tumi chai ache bolo dao'.split(' '));

function romanisedBucket(tokens) {
    let hi = 0; let bn = 0; let shared = 0; let weak = 0;
    for (const tok of tokens) {
        if (HI_STRONG.has(tok)) hi++;
        else if (BN_STRONG.has(tok)) bn++;
        else if (INDIC_SHARED.has(tok)) shared++;
        else if (INDIC_WEAK.has(tok)) weak++;
    }
    const strong = hi + bn + shared;
    if (!strong) return null;
    const hiScore = 2 * (hi + shared) + Math.min(weak, 2);
    const bnScore = 2 * (bn + shared) + Math.min(weak, 2);
    if (Math.max(hiScore, bnScore) < 3) return null; // one strong word alone is not enough to call it
    if (hiScore >= bnScore + 2) return 'hi-Latn';
    if (bnScore >= hiScore + 2) return 'bn-Latn';
    return 'und-Latn';
}

// ----- Latin ---------------------------------------------------------------------------------------------------------------
// Common function words plus the app-request words people actually type ("quiero", "créer", "ich möchte"). Loanwords that are
// the same in every language (app, game, tracker, calculator, website, quiz, list, planner) are NOT in the lists: they would let
// "calculator app" carry a verdict. A word that two languages share counts for both; the margin rule turns a near tie into 'und'.
const STOPWORDS = {
    en: 'the and with for that this my me i is are it to of in on want need make build create like please which should can what who your our their an some each every any will would could using use also just then have has be by from about new add show track tracks display allow lets where when',
    es: 'el la los las un una unos unas de del para con por que es en y mi mis quiero necesito crear hacer hazme haz aplicación aplicacion juego sitio como más pero sin sobre cuando donde también calculadora propinas recetas gastos compras tareas citas memoria equipo',
    pt: 'o a os as um uma uns umas de do da dos das para com por que é em e meu minha meus quero preciso criar fazer faça aplicativo jogo como mais mas sem sobre quando onde também não calculadora gorjeta receitas gastos compras tarefas memória loja',
    fr: 'le la les un une des du de pour avec que qui est en et mon ma mes je veux besoin créer faire fais application jeu comme plus mais sans sur quand où aussi pas très calculateur pourboire recettes courses dépenses tâches mémoire rendez-vous',
    de: 'der die das ein eine einen und mit für ich möchte brauche erstellen machen mach bitte spiel seite wie mehr aber ohne über wenn wo auch nicht sehr mein meine ist sind zu von im rechner trinkgeld rezepte einkaufsliste ausgaben aufgaben termine',
    it: 'il lo la le gli un una uno di del della per con che è e mio mia miei voglio ho bisogno creare fare fammi applicazione gioco come più ma senza su quando dove anche non molto calcolatrice mancia spesa ricette spese',
    nl: 'de het een en van voor met dat is mijn ik wil heb nodig maken maak toepassing spel zoals meer maar zonder over wanneer waar ook niet heel te op boodschappenlijst uitgaven rekenmachine recepten',
    id: 'yang dan untuk dengan saya aku ingin mau buat membuat buatkan aplikasi permainan situs seperti lebih tapi tanpa tentang kapan dimana juga tidak sangat dari ini itu di ke bisa kalkulator daftar belanja pengeluaran resep catatan janji',
    tr: 'bir ve için ile ben istiyorum lazım yapmak yap yapın uygulama oyun gibi daha ama olmadan hakkında ne zaman nerede ayrıca değil çok bu şu benim hesaplayıcı alışveriş listesi bahşiş harcamalarımı',
    pl: 'i w na z dla że jest mój moja chcę potrzebuję stworzyć zrobić zrób aplikację aplikacja gra strona jak więcej ale bez o kiedy gdzie też nie bardzo to się do lista zakupów wydatków kalkulator napiwków',
    ro: 'și în pe cu pentru că este vreau am nevoie crea face fă aplicație aplicatie joc ca mai dar fără despre când unde și nu foarte un o de la',
    sv: 'och att det är en ett för med jag vill behöver skapa göra gör spel sida som mer men utan om när var också inte mycket min mitt av på',
    da: 'og at det er en et for med jeg vil har brug skabe lave lav spil side som mere men uden om hvornår hvor også ikke meget min mit af på til',
    fi: 'ja on että minä haluan tarvitsen luoda tehdä tee sovellus peli sivu kuten enemmän mutta ilman noin milloin missä myös ei erittäin minun',
    cs: 'a v na s pro že je můj moje chci potřebuji vytvořit udělat aplikaci aplikace hra stránka jako více ale bez o kdy kde také ne velmi se to',
    hu: 'és a az egy hogy nem van szeretnék kell készíteni csinálj alkalmazás játék oldal mint több de nélkül mikor hol is nagyon az én',
    vi: 'tôi muốn cần tạo làm ứng dụng trò chơi trang như hơn nhưng không về khi nào ở đâu cũng rất của một và cho với là',
    sw: 'na ya wa kwa ni mimi nataka nahitaji kutengeneza programu mchezo tovuti kama zaidi lakini bila kuhusu lini wapi pia si sana yangu',
    tl: 'ang ng sa na at ako gusto kailangan gumawa laro para mas pero walang tungkol kailan saan din hindi napaka aking ko mo',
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

// SQL, JavaScript and similar: English-looking keywords there say nothing about the person's language.
const SQL_LIKE = /\b(?:SELECT|INSERT|UPDATE|DELETE)\b[\s\S]{0,200}?\b(?:FROM|INTO|SET|WHERE)\b/;
const CODE_PUNCT = /[{};<>]/g;
const looksLikeCode = (t) => SQL_LIKE.test(t) || /=>|={2,3}|\bfunction\s*\(/.test(t) || (t.match(CODE_PUNCT) || []).length >= 3;

function latinLanguage(text) {
    if (looksLikeCode(text)) return { lang: 'und', confidence: 'low' };
    const lower = text.toLowerCase();
    const tokens = lower.match(/\p{L}+(?:['-]\p{L}+)?/gu) || [];
    const roman = romanisedBucket(tokens);
    if (roman) return { lang: roman, confidence: 'low' };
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
 * @returns {{ lang: string, script: string, confidence: 'high'|'low' }} lang is an ISO 639-1 code, or 'und', or one of the
 *   Latin-letter buckets 'hi-Latn' (Hindi/Urdu), 'bn-Latn', 'und-Latn'; never throws.
 */
export function detectPromptLanguage(text) {
    try {
        const t = typeof text === 'string' ? text.slice(0, 2000) : '';
        const { script, counts } = detectScript(t);
        if (script === 'none' || script === 'other') return { lang: 'und', script, confidence: 'low' };
        if (script === 'cjk') {
            if (counts.kana > 0) return { lang: 'ja', script, confidence: 'high' };
            if (counts.hangul > 0) return { lang: 'ko', script, confidence: 'high' };
            const lang = hanLanguage(t);
            return { lang, script, confidence: lang === 'und' ? 'low' : 'high' };
        }
        if (script === 'cyrillic') return { lang: cyrillicLanguage(t), script, confidence: 'high' };
        if (script === 'arabic') { const lang = arabicLanguage(t); return { lang, script, confidence: lang === 'und' ? 'low' : 'high' }; }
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
