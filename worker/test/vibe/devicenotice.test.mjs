import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NOTICES, NOTICE_ID, noticeLanguage, noticeHtml, addDeviceNotice, removeDeviceNotice, hasDeviceNotice, withDeviceNote } from '../../lib/devicenotice.js';
import { createBackendPlan, REFERENCE_HTML, REFERENCE_SCHEMA } from '../../lib/backendplan.js';

const SERVER = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
const LOCAL = { 'index.html': '<!DOCTYPE html><html><head><title>x</title></head><body class="a"><h1>Orders</h1><script>localStorage.setItem("o","1")</script></body></html>' };
const PLATFORM = { 'index.html': REFERENCE_HTML, 'vibe.schema.json': REFERENCE_SCHEMA };
const plan = (words, extra = {}) => createBackendPlan({ enabled: true, vibeOn: true, words, ...extra });

test('the language of the request picks the notice language; unclear text gets English', () => {
    const cases = {
        'a todo app with login so every user has their own list': 'en',
        'una app de tareas con inicio de sesión para que cada usuario tenga sus listas': 'es',
        'um app de tarefas com login para que cada usuário tenha suas listas': 'pt',
        "une application de tâches avec connexion pour que chaque utilisateur ait ses listes": 'fr',
        'eine Aufgaben-App mit Anmeldung, damit jeder Benutzer seine eigene Liste hat': 'de',
        "un'app di attività con accesso per ogni utente e le sue liste": 'it',
        'bir yapılacaklar uygulaması, her kullanıcı için giriş ile': 'tr',
        'buatkan aplikasi tugas dengan login untuk setiap pengguna': 'id',
        'ứng dụng ghi chú có đăng nhập cho mỗi người dùng': 'vi',
        'приложение для заметок со входом для каждого пользователя': 'ru',
        'застосунок для нотаток із входом для кожного користувача': 'uk',
        'تطبيق مهام مع تسجيل الدخول لكل مستخدم': 'ar',
        'یک برنامه یادداشت با ورود برای هر کاربر بساز': 'fa',
        'אפליקציית משימות עם התחברות לכל משתמש': 'he',
        'हर यूज़र के लिए लॉगिन वाला टूडू ऐप': 'hi',
        'แอปจดบันทึกที่มีการเข้าสู่ระบบ': 'th',
        'ユーザーごとにログインできるToDoアプリ': 'ja',
        '사용자마다 로그인하는 할 일 앱': 'ko',
        '每个用户都能登录的待办应用': 'zh',
        '': 'en', '12345': 'en', 'todo': 'en',
    };
    for (const [w, lang] of Object.entries(cases)) assert.equal(noticeLanguage(w), lang, w);
    assert.equal(noticeLanguage(undefined), 'en');
});

test('every language has a sentence and a close label, and the bar escapes and sets direction', () => {
    for (const [lang, [text, close]] of Object.entries(NOTICES)) { assert.ok(text.length > 20 && close.length > 0, lang); assert.ok(noticeHtml(lang).includes(`lang="${lang}"`)); }
    assert.match(noticeHtml('ar'), /dir="rtl"/);
    assert.match(noticeHtml('fa'), /dir="rtl"/);
    assert.match(noticeHtml('en'), /dir="ltr"/);
    assert.match(noticeHtml('xx'), /lang="en"/);
    assert.ok(!/<script/i.test(noticeHtml('fr')));
});

test('the bar goes right after <body>, once, and comes out cleanly', () => {
    const a = addDeviceNotice(LOCAL, 'es');
    assert.equal(a.added, true);
    assert.ok(a.files['index.html'].includes(`<body class="a"><!-- ${NOTICE_ID} --><div id="${NOTICE_ID}"`));
    assert.ok(a.files['index.html'].includes(NOTICES.es[0]));
    assert.equal(hasDeviceNotice(a.files), true);
    const again = addDeviceNotice(a.files, 'en'); // a later change keeps the first language and does not add a second bar
    assert.equal(again.added, false);
    assert.equal(again.files['index.html'].split(`id="${NOTICE_ID}"`).length, 2);
    assert.equal(removeDeviceNotice(a.files).files['index.html'], LOCAL['index.html']);
    assert.deepEqual(addDeviceNotice({ 'app.js': 'x' }, 'en'), { files: { 'app.js': 'x' }, added: false });
    assert.ok(addDeviceNotice({ 'index.html': '<h1>no body tag</h1>' }, 'en').files['index.html'].startsWith(`<!-- ${NOTICE_ID} -->`));
});

test('asked for accounts, delivered on the device only: the app shows the notice and the record says so', () => {
    const done = plan('una app de pedidos con inicio de sesión para mis clientes').finish(LOCAL);
    assert.ok(done.files['index.html'].includes(NOTICES.es[0]));
    assert.equal(done.record.deviceOnly, true);
    assert.equal(done.record.notice, 'es');
    assert.equal(done.record.used, false);
});

test('an app on the platform, or a request that asked for nothing shared, gets no notice', () => {
    const p = plan('a todo app with login so every user has their own list').finish(PLATFORM);
    assert.equal(hasDeviceNotice(p.files), false);
    assert.equal(p.record.deviceOnly, undefined);
    const n = plan('a pomodoro timer').finish(LOCAL);
    assert.deepEqual(n.files, LOCAL);
    assert.equal(n.record.deviceOnly, undefined);
});

test('a change that moves the app onto the platform removes the old notice; an unrelated change keeps it', () => {
    const withBar = addDeviceNotice(PLATFORM, 'en').files;
    const moved = plan('add login so people keep their posts', { kind: 'tweak', existing: LOCAL }).finish(withBar);
    assert.equal(hasDeviceNotice(moved.files), false);
    const local = addDeviceNotice(LOCAL, 'en').files;
    const kept = plan('make the buttons blue', { kind: 'tweak', existing: local }).finish(local);
    assert.equal(hasDeviceNotice(kept.files), true);
});

test('the creator notes carry the same sentence', () => {
    assert.equal(withDeviceNote({ changed: 'Built it.' }, { deviceOnly: true, notice: 'en' }).changed, `Built it. ${NOTICES.en[0]}`);
    assert.deepEqual(withDeviceNote(null, { deviceOnly: true, notice: 'ko' }), { changed: NOTICES.ko[0] });
    const once = withDeviceNote({ changed: 'x' }, { deviceOnly: true, notice: 'en' });
    assert.deepEqual(withDeviceNote(once, { deviceOnly: true, notice: 'en' }), once);
    const n = { changed: 'x' };
    assert.equal(withDeviceNote(n, { used: true }), n);
    assert.equal(withDeviceNote(n, undefined), n);
});

test('the worker adds the note only when notes were asked for', () => {
    assert.match(SERVER, /notes: notes \? extras\.notes\(withDeviceNote\(r\.notes, done\?\.record\)\) : r\.notes/);
});

test('Spanish, Portuguese and French requests are not read as Dutch or Italian ("de" and "en" decide nothing)', () => {
    assert.equal(noticeLanguage('um jogo de quiz de geografia com ranking de todos os jogadores'), 'pt');
    assert.equal(noticeLanguage('crie um site de portfólio de fotografia'), 'pt');
    assert.equal(noticeLanguage('aplicativo de controle de gastos do mês'), 'pt');
    assert.equal(noticeLanguage('crea un juego de preguntas de películas animadas con puntuación'), 'es');
    assert.equal(noticeLanguage('une application de réservation pour mon salon de coiffure'), 'fr');
    assert.equal(noticeLanguage('maak een app voor mijn boodschappenlijst met de prijzen'), 'nl');
    assert.equal(noticeLanguage('un gioco di quiz con una classifica'), 'it');
});
