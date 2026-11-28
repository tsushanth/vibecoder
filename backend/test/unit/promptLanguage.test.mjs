import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPromptLanguage, detectScript, promptTags, PROMPT_SCRIPTS } from '../../lib/promptLanguage.js';

// Hand-written prompts in the style people type (short, imperative, sometimes with English app words). Not a benchmark: the
// Latin set is small and was used while tuning the word lists, so treat the accuracy line below as a regression guard.
const NON_LATIN = [
    ['Сделай приложение для учёта расходов', 'ru', 'cyrillic'],
    ['Мне нужна игра змейка с таблицей рекордов', 'ru', 'cyrillic'],
    ['Зроби додаток для обліку витрат, який працює без інтернету', 'uk', 'cyrillic'],
    ['اريد تطبيق لحساب المصاريف الشهرية', 'ar', 'arabic'],
    ['یک برنامه برای مدیریت کارهای روزانه بساز', 'fa', 'arabic'],
    ['مجھے ایک ایسی ایپ چاہیے جو میرے خرچے ٹریک کرے', 'ur', 'arabic'],
    ['मुझे अपनी दुकान के हिसाब के लिए एक ऐप चाहिए', 'hi', 'devanagari'],
    ['माझ्या दुकानासाठी एक अ‍ॅप बनवा ज्यात ळ अक्षर आहे', 'mr', 'devanagari'],
    ['আমার দোকানের হিসাব রাখার একটি অ্যাপ বানাও', 'bn', 'bengali'],
    ['எனது கடைக்கான கணக்கு செயலி உருவாக்கு', 'ta', 'tamil'],
    ['做一个记账的应用，可以按月统计', 'zh', 'cjk'],
    ['請幫我做一個學習單字的遊戲', 'zh', 'cjk'],
    ['家計簿のアプリを作ってください', 'ja', 'cjk'],
    ['운동 기록을 저장하는 앱을 만들어줘', 'ko', 'cjk'],
    ['ทำแอปจดรายจ่ายประจำวัน', 'th', 'thai'],
    ['Φτιάξε μια εφαρμογή για τα έξοδά μου', 'el', 'greek'],
    ['בנה לי אפליקציה למעקב אחרי הוצאות', 'he', 'hebrew'],
    ['ქმენი აპლიკაცია ხარჯების აღრიცხვისთვის', 'ka', 'georgian'],
];

const LATIN = [
    ['I want an app that tracks my gym workouts and shows progress charts', 'en'],
    ['Make a simple calculator for splitting the bill with friends', 'en'],
    ['Create a website for my bakery with a menu and opening hours', 'en'],
    ['Build a tracker for my daily water intake', 'en'],
    ['Quiero una aplicación para llevar las cuentas de mi tienda', 'es'],
    ['Hazme un juego de memoria con cartas para niños', 'es'],
    ['Necesito una app para organizar las citas de mi consultorio', 'es'],
    ['¡Crea una página web para mi restaurante!', 'es'],
    ['Quero um aplicativo para controlar os gastos da minha casa', 'pt'],
    ['Faça um jogo da velha com placar para dois jogadores', 'pt'],
    ['Preciso de um site para a minha loja de roupas', 'pt'],
    ['Eu não quero anúncios, só um app simples de tarefas', 'pt'],
    ['Je veux une application pour suivre mes dépenses mensuelles', 'fr'],
    ['Crée un jeu de quiz sur la géographie pour mes élèves', 'fr'],
    ['Fais-moi un site avec la carte de mon restaurant et les horaires', 'fr'],
    ['Ich möchte eine App, die meine Ausgaben pro Monat zeigt', 'de'],
    ['Mach ein Spiel für Kinder mit Tieren und Zahlen', 'de'],
    ['Erstelle eine Webseite für meinen Friseursalon mit Preisen', 'de'],
    ['Voglio un\'app per gestire le prenotazioni del mio ristorante', 'it'],
    ['Fammi un gioco di carte per due giocatori', 'it'],
    ['Ik wil een app om mijn uitgaven bij te houden', 'nl'],
    ['Maak een spel voor kinderen met dieren en getallen', 'nl'],
    ['Saya ingin aplikasi untuk mencatat pengeluaran harian saya', 'id'],
    ['Buatkan game tebak kata untuk anak-anak dengan skor', 'id'],
    ['Bana günlük harcamalarımı takip eden bir uygulama yap', 'tr'],
    ['Çocuklar için hafıza oyunu yapmak istiyorum', 'tr'],
    ['Chcę aplikację do zapisywania moich wydatków', 'pl'],
    ['Zrób grę w węża z tabelą wyników', 'pl'],
    ['Vreau o aplicație pentru urmărirea cheltuielilor mele', 'ro'],
    ['Jag vill ha en app för att hålla koll på mina utgifter', 'sv'],
    ['Jeg vil have en app til at holde styr på mine udgifter', 'da'],
    ['Haluan sovelluksen jolla seuraan menojani', 'fi'],
    ['Chci aplikaci pro sledování mých výdajů', 'cs'],
    ['Szeretnék egy alkalmazást a kiadásaim követésére', 'hu'],
    ['Tôi muốn tạo ứng dụng quản lý chi tiêu hàng ngày', 'vi'],
    ['Nataka programu ya kufuatilia matumizi yangu', 'sw'],
    ['Gusto ko ng app para sa pagsubaybay ng gastos ko', 'tl'],
];

test('non-Latin scripts: language and script are exact', () => {
    for (const [text, lang, script] of NON_LATIN) {
        const r = detectPromptLanguage(text);
        assert.equal(r.script, script, `script of: ${text}`);
        assert.equal(r.lang, lang, `lang of: ${text}`);
    }
});

test('Latin prompts: the language is right for at least 90% and never confidently wrong on the rest', () => {
    let ok = 0; const wrong = [];
    for (const [text, lang] of LATIN) {
        const r = detectPromptLanguage(text);
        assert.equal(r.script, 'latin');
        if (r.lang === lang) ok++; else if (r.lang !== 'und') wrong.push(`${lang} -> ${r.lang}: ${text}`);
    }
    assert.ok(ok / LATIN.length >= 0.9, `only ${ok}/${LATIN.length} right`);
    assert.deepEqual(wrong, [], 'a wrong answer is worse than und');
});

test('too little evidence stays undetermined instead of guessing English', () => {
    for (const text of ['snake game', 'todo', 'tic tac toe', 'calculator pro', 'qwerty zxcv']) {
        const r = detectPromptLanguage(text);
        assert.equal(r.script, 'latin');
        assert.equal(r.lang, 'und', text);
    }
});

test('nothing to read: no letters, empty, wrong types', () => {
    assert.deepEqual(detectPromptLanguage('12345 !!! 🎮🎮'), { lang: 'und', script: 'none', confidence: 'low' });
    assert.equal(detectPromptLanguage('').script, 'none');
    assert.equal(detectPromptLanguage(null).script, 'none');
    assert.equal(detectPromptLanguage({ a: 1 }).script, 'none');
    assert.equal(detectPromptLanguage(42).lang, 'und');
});

test('mixed scripts: the script with the most letters decides; kana makes Japanese, not Chinese', () => {
    assert.equal(detectScript('Сделай todo app для работы').script, 'cyrillic');
    assert.equal(detectPromptLanguage('make a 日本語 app for me please and thanks').script, 'latin');
    assert.equal(detectPromptLanguage('日本語のアプリ 漢字').lang, 'ja');
    assert.equal(detectPromptLanguage('这是一个应用 漢字').lang, 'zh');
});

test('one distinctive letter is not enough to flip Latin to another language', () => {
    // a single ñ in an otherwise English prompt for a name
    assert.equal(detectPromptLanguage('make a birthday card app for my friend Peña with the and for').lang === 'es', false);
});

test('promptTags returns only the two stored values, and scripts stay on the closed list', () => {
    assert.deepEqual(Object.keys(promptTags('Quiero una app para mi gimnasio')).sort(), ['prompt_lang', 'prompt_script']);
    for (const [text] of NON_LATIN) assert.ok(PROMPT_SCRIPTS.includes(promptTags(text).prompt_script), text);
    assert.ok(PROMPT_SCRIPTS.includes(promptTags('???').prompt_script));
});

test('long input is bounded and fast', () => {
    const big = 'the app for my '.repeat(50_000);
    const t = Date.now();
    const r = detectPromptLanguage(big);
    assert.equal(r.lang, 'en');
    assert.ok(Date.now() - t < 200, 'only the first 2000 characters are read');
});

test('the result never contains the prompt text', () => {
    const r = detectPromptLanguage('secret-project-name zebra quiero crear una app');
    assert.ok(!JSON.stringify(r).includes('zebra'));
});

test('kanji-only Japanese is never called Chinese: Han text with no kana abstains unless a Chinese-only form or word is present', () => {
    // The recheck's probes, and more: every character here is a kanji Japanese uses (在 不 要 有 和 他 都 学 件 点 建 游 個 請 給 的 我 是 了 想).
    for (const t of ['在庫管理', '不要品管理', '家計簿作成', '有料会員', '都市計画', '学習計画', '在庫件数', '建築図面', '遊園地', '個人請求', '的確管理', '我家計画']) {
        const r = detectPromptLanguage(t);
        assert.equal(r.script, 'cjk', t);
        assert.equal(r.lang, 'und', `${t} must abstain, got ${r.lang}`);
    }
    // Chinese still works where the text itself says so: simplified-only forms, traditional-only forms, Chinese-only words.
    for (const t of ['计算器', '待办事项', '贪吃蛇游戏', '给我的餐厅做一个有菜单和预订功能的网站', '請幫我做一個學習單字的遊戲', '我想要一个记账应用', '这是一個應用']) assert.equal(detectPromptLanguage(t).lang, 'zh', t);
    // Kana or Hangul still decide Japanese and Korean.
    assert.equal(detectPromptLanguage('在庫管理アプリを作って').lang, 'ja');
    assert.equal(detectPromptLanguage('재고 관리 앱').lang, 'ko');
});
