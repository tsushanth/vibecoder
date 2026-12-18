// Language label for a prompt: Unicode script first, then stopword rules for Latin script, Urdu/Persian/Arabic markers for Arabic
// script. No dependency and no model call. It guesses; where it is not confident it says `other` (Latin script), `ar-script`
// (Arabic script, language not told) or `other-script` (a script with no label here) instead of picking one.
// Measured on a small hand-written set, not on real prompts: see docs/language-first-chips.md and test/unit/promptLang.test.mjs.

const MAX_CHARS = 2000;

// ---- scripts ---------------------------------------------------------------------------------------------------------------------
const SCRIPTS = Object.freeze([
    ['hangul', /\p{Script=Hangul}/u], ['han', /\p{Script=Han}/u], ['kana', /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
    ['arabic', /\p{Script=Arabic}/u], ['cyrillic', /\p{Script=Cyrillic}/u], ['devanagari', /\p{Script=Devanagari}/u],
    ['thai', /\p{Script=Thai}/u], ['hebrew', /\p{Script=Hebrew}/u], ['bengali', /\p{Script=Bengali}/u], ['tamil', /\p{Script=Tamil}/u],
    ['telugu', /\p{Script=Telugu}/u], ['greek', /\p{Script=Greek}/u], ['latin', /\p{Script=Latin}/u],
]);
const SCRIPT_LABEL = Object.freeze({ hangul: 'ko', han: 'zh', thai: 'th', hebrew: 'he', bengali: 'bn', tamil: 'ta', telugu: 'te', greek: 'el', devanagari: 'hi' });

// ---- Arabic script: Urdu, Persian, Arabic ----------------------------------------------------------------------------------------
// Pe, che, gaf and zhe are ordinary Urdu letters too, so they never decide for Persian. Urdu is recognised by its own letters
// (tte, dde, rre, noon ghunna, bari ye, heh doachashmee) or its common words; Persian by its common words; Arabic is what is left
// when no Urdu/Persian-style letter is present at all.
const URDU_LETTERS = /[ٹڈڑںےھۓ]/g;
const URDU_WORDS = new Set('ہے ہیں کا کی کے میں ایک اور سے کو مجھے میری میرا میرے بنا بناؤ بنانا بنانے لیے چاہیے چاہئے چاہتا کرو کرے یہ وہ جو پر نہیں بھی ہو والی والا کیلئے'.split(' '));
const PERSIAN_WORDS = new Set('است که را برای می این یک با از در بساز بسازید میخوام می‌خواهم می‌خواهم میخواهم برنامه‌ای من‌ام برنامه‌ام کسب‌وکار وب‌سایت'.split(' '));
const NOT_ARABIC = /[پچگژیک]/; // pe che gaf zhe farsi-yeh keheh: Persian/Urdu forms of letters Arabic writes differently or lacks

function arabicScriptLang(s) {
    const words = s.match(/[\p{L}\p{M}‌]+/gu) || [];
    const urdu = (s.match(URDU_LETTERS) || []).length + words.filter((w) => URDU_WORDS.has(w)).length;
    const persian = words.filter((w) => PERSIAN_WORDS.has(w) || PERSIAN_WORDS.has(w.replace(/‌/g, ''))).length
        + words.filter((w) => /‌/.test(w) && /ی|ک|می/.test(w)).length;
    if (urdu > 0 && urdu >= persian) return 'ur';
    if (persian > 0) return 'fa';
    return NOT_ARABIC.test(s) ? 'ar-script' : 'ar';
}

// ---- Latin script: stopwords ----------------------------------------------------------------------------------------------------
// A stopword is 1 point. English also gets half a point for common app words that are not stopwords (list, order, tracker ...) because
// short English requests often have no stopword. The word "app" is in no list (it is everyone's). The best language needs at least 1 point.
// A tie goes to the NON-English language (English words are loaned everywhere, so "Order list app banao" is Hinglish), a tie between two
// non-English languages is `other`. Indonesian and Malay share most words and are told apart only by words each has alone.
const w = (s) => s.split(' ');
const STOP = Object.freeze({
    en: w('the and with for build create make that can want you a to of my need show is it i'),
    es: w('una para que con crear hacer hazme haz quiero necesito aplicación aplicacion el los las un mi mis de la'),
    pt: w('um uma para com criar crie fazer faça faca aplicativo quero você voce não nao de meu minha os as preciso'),
    fr: w('une pour avec créer creer application les des je un le la veux fais'),
    it: w('una per con che voglio creare crea fammi applicazione il lo gli un di del la le mio'),
    de: w('eine und für fur erstelle mit der die das ich möchte mein ein'),
    nl: w('een het van voor met ik wil maak niet mijn'),
    pl: w('aplikacja aplikację aplikacje chcę chce dla jest się nie zrób stwórz mój'),
    tr: w('bir ve için icin uygulama yap istiyorum ile bana olsun'),
    vi: w('tôi toi một mot và va có co cho của cua ứng tạo ung dung tao muốn muon làm lam'),
    hinglish: w('hai kya ka ki ke ko se ek aur mujhe mera meri mere banao banado banana chahiye chahie karo karna wala wali wale bana dikhao dukan dukaan nahi bhi jo kaise likhne rakhne khata udhar hisab kitab mazdoor mazdooron hazri paise'),
});
const ID_ONLY = new Set(w('buatkan aku bisa mau bikin toko kasir banget nggak'));
const MS_ONLY = new Set(w('boleh mahu senarai laman kedai tempah permainan tugasan jejak perbelanjaan awak'));
const ID_MS_SHARED = new Set(w('aplikasi yang dan untuk dengan saya buat ada dari ini di'));
const EN_WEAK = new Set(w('list order orders tracker notes note calculator game website site page planner board timer quiz chat dashboard blog store shop booking schedule price prices simple todo task tasks habit budget landing portfolio recipe inventory kanban expense expenses tip'));
const TR_LETTERS = /[ğışİ]/;
// Vietnamese-only letters (tone marks on a, e, i, o, u, y and the horn letters). Breve and d-stroke are also Romanian/Croatian, so they need two.
const VI_ONLY = /[ơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi;
const VI_WEAK = /[ăđ]/gi;

const SETS = Object.freeze(Object.fromEntries(Object.entries(STOP).map(([k, v]) => [k, new Set(v)])));

function latinLang(s) {
    if ((s.match(VI_ONLY) || []).length >= 1 || (s.match(VI_WEAK) || []).length >= 2) return 'vi';
    const words = s.toLowerCase().match(/[\p{L}']+/gu) || [];
    const score = Object.fromEntries(Object.keys(SETS).map((k) => [k, 0]));
    let idOnly = 0, msOnly = 0, idShared = 0;
    for (const word of words) {
        for (const k of Object.keys(SETS)) if (SETS[k].has(word)) score[k] += 1;
        if (EN_WEAK.has(word)) score.en += 0.5;
        if (ID_ONLY.has(word)) idOnly++;
        if (MS_ONLY.has(word)) msOnly++;
        if (ID_MS_SHARED.has(word) || ID_ONLY.has(word) || MS_ONLY.has(word)) idShared++;
    }
    if (TR_LETTERS.test(s)) score.tr += 2;
    // Indonesian / Malay: scored together, then split on the words only one of them uses (Indonesian when neither has any).
    const idms = idShared;
    const ranked = Object.entries({ ...score, idms }).sort((a, b) => b[1] - a[1]);
    const [best, top] = ranked[0];
    if (top < 1) return 'other';
    const tied = ranked.filter(([, v]) => v === top).map(([k]) => k);
    let label;
    if (tied.length === 1) label = best;
    else {
        const nonEn = tied.filter((k) => k !== 'en');
        if (nonEn.length === 1) label = nonEn[0];
        else return 'other';
    }
    if (label === 'idms') return msOnly > idOnly ? 'ms' : 'id';
    return label === 'hinglish' ? 'hi-Latn' : label;
}

/** The label of a prompt: one of PROMPT_LANGS (lib/promptTags.js). Never throws; the text is read, never kept. */
export function detectPromptLang(text) {
    try {
        const s = String(text ?? '').slice(0, MAX_CHARS);
        const count = Object.fromEntries([...SCRIPTS.map(([k]) => [k, 0]), ['otherscript', 0]]);
        let total = 0;
        for (const ch of s) {
            if (!/\p{L}/u.test(ch)) continue;
            total++;
            let hit = false;
            for (const [k, re] of SCRIPTS) if (re.test(ch)) { count[k]++; hit = true; break; }
            if (!hit) count.otherscript++;
        }
        if (total === 0) return 'und';
        const top = Object.keys(count).reduce((a, b) => (count[b] > count[a] ? b : a));
        if (count.kana > 0.1 * total || top === 'kana') return 'ja';
        if (top === 'arabic') return arabicScriptLang(s);
        if (top === 'cyrillic') return /[їєґ]/.test(s) ? 'uk' : 'ru';
        if (top === 'otherscript') return 'other-script';
        if (Object.hasOwn(SCRIPT_LABEL, top)) return SCRIPT_LABEL[top];
        return latinLang(s);
    } catch { return 'und'; }
}
