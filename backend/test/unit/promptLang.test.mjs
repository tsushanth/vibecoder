import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPromptLang } from '../../lib/promptLang.js';
import { PROMPT_LANGS } from '../../lib/promptTags.js';
import { measure } from '../helpers/promptLangReport.mjs';

const is = (text, want) => assert.equal(detectPromptLang(text), want, text);
const NOT_TOLD = new Set(['other', 'ar-script', 'other-script', 'und']);

test('Urdu is Urdu, not Persian: Urdu-only letters and common words decide, pe/che/gaf never do', () => {
    is('مجھے ایک ایپ بنا دو جو آرڈر ٹریک کرے', 'ur');
    is('میری دکان کے لیے حساب کتاب کی ایپ بناؤ', 'ur');
    is('ادھار کھاتہ بنانا ہے', 'ur');
    is('ٹائمر بناؤ', 'ur');
    is('پیسوں کا حساب', 'ur'); // pe, but "کا" is Urdu
    // Persian by its own words
    is('برای کافه‌ام یک برنامه سفارش بساز', 'fa');
    is('وب‌سایت برای رستوران من', 'fa');
    // Arabic: none of the Urdu or Persian forms
    is('أريد تطبيق لحجز المواعيد', 'ar');
    // a Persian/Urdu-style letter and no Urdu or Persian word: not told
    is('چایخانه', 'ar-script');
    is('گیم', 'ar-script');
});

test('letters in scripts without a Latin-style rule get their own label, not the label for "no letters"', () => {
    is('আমার দোকানের জন্য একটি অ্যাপ বানাও', 'bn');
    is('என் கடைக்கு ஒரு செயலி உருவாக்கு', 'ta');
    is('నా దుకాణం కోసం ఒక యాప్ తయారు చేయండి', 'te');
    is('Θέλω να φτιάξω μια εφαρμογή', 'el');
    is('ગુજરાતી એપ બનાવો', 'other-script'); // Gujarati: no label here
    is('😀😀', 'und');
    is('12345 !!!', 'und');
    is('', 'und');
    is(undefined, 'und');
    is(null, 'und');
});

test('short Hinglish is Hinglish: English words are loaned, so an English-only hit never beats a Hinglish word', () => {
    is('Order list app banao', 'hi-Latn');
    is('Tracker app banao', 'hi-Latn');
    is('khata app', 'hi-Latn');
    is('mujhe ek dukan ka app chahiye', 'hi-Latn');
    is('kaise banate hain todo list', 'hi-Latn');
    is('dukaan ka stock app', 'hi-Latn');
    // and English that merely contains an app word stays English
    is('Build a habit tracker app', 'en');
    is('a to do list', 'en');
    is('Order tracker for customers', 'en');
});

test('a tie goes to the non-English language; a tie between two non-English languages is not told', () => {
    // one point each: English "a" and Spanish "una"... but Italian also has "una", so Spanish and Italian tie -> other
    is('Una app a medida', 'other');
    // one point each between English and one other language: the other language
    is('Order list app banao', 'hi-Latn');
    is('fammi una lista', 'it'); // it: fammi, una (2) vs es: una (1)
    is('hazme una lista', 'es');
});

test('Italian, Polish, Dutch and Malay are not pulled into Spanish, English, English and Indonesian', () => {
    is('Voglio creare una app per il mio negozio', 'it');
    is('Chcę stworzyć aplikację dla mojego sklepu', 'pl');
    is('Ik wil een app maken voor mijn winkel', 'nl');
    is('Saya mahu buat aplikasi untuk kedai saya', 'ms');
    is('buat senarai tugasan untuk saya', 'ms');
    is('Buatkan aplikasi kasir untuk toko saya', 'id');
    is('aplikasi untuk mencatat pengeluaran', 'id'); // shared words only: Indonesian is the default
    // the Polish "to" must not make an English "to do" Polish
    is('to do list for my shop', 'en');
});

test('Vietnamese by its own letters, Turkish by its own letters, Latin text with no stopword is not told', () => {
    is('trang web bán quần áo', 'vi');
    is('tôi muốn một ứng dụng bán hàng', 'vi');
    is('kronometre', 'other');
    is('kanban panosu', 'other');
    is('Bana bir uygulama yap', 'tr');
    is('günlük satış defteri', 'tr');
});

test('scripts: Hindi, Arabic, Russian/Ukrainian, Korean, Japanese, Chinese, Thai, Hebrew', () => {
    is('मुझे दुकान के लिए एक ऐप बनाओ', 'hi');
    is('создай приложение для заметок', 'ru');
    is('створи застосунок їжа', 'uk');
    is('앱을 만들어줘', 'ko');
    is('カレンダーアプリを作って', 'ja');
    is('做一个记账应用', 'zh');
    is('สร้างแอปจดบันทึก', 'th');
    is('בנה לי אפליקציה', 'he');
});

test('never throws, never slow, every label is on the closed list', () => {
    assert.equal(detectPromptLang({ toString() { throw new Error('x'); } }), 'und');
    assert.equal(detectPromptLang(12345), 'und');
    const t0 = performance.now();
    assert.equal(detectPromptLang('a '.repeat(50000)), 'en');
    assert.ok(performance.now() - t0 < 200);
    for (const text of ['hello world and the app', 'hola quiero una app', 'x', '😀', 'ああ', '가나', '中文', 'ابج', 'абв', 'कखग', 'กขค', 'אבג', 'অআ', 'அஆ', 'అఆ', 'αβγ', 'ქართული']) {
        assert.ok(PROMPT_LANGS.includes(detectPromptLang(text)), text);
    }
});

// The measured accuracy that the docs quote. The set is hand-written (test/fixtures/promptLangSet.mjs), so these are floors on a friendly
// sample, not an estimate for real prompts. Run `node test/helpers/promptLangReport.mjs` for the table.
test('measured on the hand-written set: right most of the time, "not told" instead of wrong, rarely confidently wrong', () => {
    const { rows, right, total } = measure();
    assert.ok(total >= 450, `set size ${total}`);
    for (const lang of ['en', 'es', 'pt', 'id', 'hi-Latn', 'hi', 'ar', 'tr', 'vi', 'ur', 'fa']) assert.equal(rows[lang].n, 30, lang);
    let confidentlyWrong = 0;
    for (const [lang, r] of Object.entries(rows)) {
        for (const [got, n] of Object.entries(r.got)) if (got !== lang && !NOT_TOLD.has(got)) confidentlyWrong += n;
    }
    assert.ok(confidentlyWrong <= Math.ceil(0.02 * total), `confidently wrong ${confidentlyWrong} of ${total}`);
    assert.ok(right / total >= 0.85, `right ${right} of ${total}`);
    // the languages the chips are about must not be mostly "not told"
    for (const lang of ['en', 'es', 'pt', 'id', 'hi-Latn', 'hi', 'ar', 'tr', 'vi', 'ur']) assert.ok(rows[lang].correct / rows[lang].n >= 0.7, `${lang} ${rows[lang].correct}/${rows[lang].n}`);
    assert.ok(rows.fa.correct / rows.fa.n >= 0.5, 'Persian is the weakest: many are not told');
    // Urdu is not read as Persian, and no language is read as another large one
    assert.equal(rows.ur.got.fa ?? 0, 0);
    assert.equal(rows.it.got.es ?? 0, 0); assert.equal(rows.pl.got.en ?? 0, 0); assert.equal(rows.nl.got.en ?? 0, 0); assert.equal(rows.ms.got.id ?? 0, 0);
});
