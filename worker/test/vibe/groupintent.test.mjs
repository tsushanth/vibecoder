// Shared-data detection in every language the app asks questions in (the 16 Dec Russian family list was built as private lists).
// SHARED: a group adds to it together -> scope 'group'. PRIVATE: one person's data, including near misses -> never 'group'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeNeeds, groupIntent } from '../../lib/backendneeds.js';

export const SHARED = [
    // 18 Dec bench: these were built with tables nobody could add to without signing in (a sign-in wall on open)
    'inventory tracker for my small warehouse with low-stock alerts, used by me and two employees',
    'eine App für unseren Sportverein, in der Mitglieder sich für Trainingstermine eintragen und alle die Teilnehmerliste sehen',
    'a group chat room for my study group where everyone sees messages',
    'Сделай канбан-доску для задач с колонками и перетаскиванием, чтобы вся команда видела одни и те же задачи',
    'tengeneza programu ya kikundi cha akiba (chama) ambapo wanachama wanaongeza michango yao na kila mtu anaona jumla',
    'arkadaşımla farklı telefonlardan oynayabileceğim online XOX oyunu',
    '做一个和室友分摊账单的应用，每个人都能看到谁欠谁多少钱',
    'an app where my family can share recipes and leave comments on each other\'s recipes',
    // shared score tables: the 18 Dec Spanish quiz ("una tabla de récords para todos los jugadores") was built with scores on one device
    'crea un juego de preguntas de películas animadas con puntuación y una tabla de récords para todos los jugadores',
    'a trivia game with a leaderboard for everyone',
    'a tetris clone with a global leaderboard',
    'a quiz with high scores everyone can see',
    'un quiz avec un classement de tous les joueurs',
    'ein Quiz mit einer Bestenliste für alle Spieler',
    'игра-викторина с общей таблицей рекордов для всех игроков',
    'um jogo de quiz com ranking de todos os jogadores',
    'un gioco di quiz con una classifica condivisa tra tutti i giocatori',
    'game tebak kata dengan papan skor untuk semua pemain',
    'सभी खिलाड़ियों के लिए लीडरबोर्ड वाला क्विज़ गेम',
    'لعبة أسئلة مع لوحة الصدارة لجميع اللاعبين',
    'みんなで競えるランキング付きのクイズゲーム',
    '모든 플레이어가 볼 수 있는 순위가 있는 퀴즈 게임',
    '所有玩家共享排行榜的问答游戏',
    'a team lunch poll where everyone can vote and see results',
    'a shopping list the whole family can add to',
    'a chore board for my roommates where each person ticks off what they did',
    'a packing list for our camping trip that all my friends can add items to',
    'список покупок для всей семьи, чтобы каждый мог добавлять продукты и отмечать купленное',
    'семейный список дел, где все могут отмечать сделанное',
    'una lista de la compra para toda la familia, donde todos pueden añadir cosas',
    'una app donde cada miembro del equipo apunta qué trae a la cena',
    'uma lista de compras para toda a família, onde todos podem adicionar itens',
    'une liste de courses pour toute la famille où chacun peut ajouter des articles',
    'eine Einkaufsliste für die ganze Familie, jeder kann etwas hinzufügen',
    'WG-Putzplan, alle Mitbewohner können abhaken was erledigt ist',
    'una lista della spesa per tutta la famiglia dove ognuno può aggiungere prodotti',
    'पूरे परिवार के लिए खरीदारी की लिस्ट जिसमें हर कोई सामान जोड़ सके',
    'daftar belanja keluarga di mana setiap anggota bisa menambah barang',
    'قائمة تسوق للعائلة كلها حيث يمكن لكل فرد إضافة أغراض',
    'aile alışveriş listesi, herkes ürün ekleyebilsin',
    '家族みんなで追加できる買い物リスト',
    '가족 모두가 추가할 수 있는 장보기 목록',
    '全家人都可以添加的购物清单',
];
export const PRIVATE = [
    // near misses of the people-together words
    'a calculator my family can use',
    'a portfolio my family can see',
    'a board game for my friends on one phone',
    'an event countdown app with multiple countdowns and a link I can share with friends',
    // score tables that stay on the device
    'a snake game with a high score leaderboard',
    'a snake game where I can beat my own high score',
    'a quiz for the whole family on one phone with high scores',
    'juego de memoria con récords guardados en este dispositivo',
    'un juego de preguntas para mí con mis mejores puntuaciones',
    'ein Tetris mit Highscore nur für mich',
    'игра змейка с рекордами на этом телефоне',
    'a restaurant website with our ranking in the city guide',
    'a habit tracker with daily streaks that saves my data',
    'my personal to-do list',
    'a workout log for me',
    'a website for my football team with our fixtures and photos',
    'a quiz game for the whole family to play on one phone',
    'a recipe book where I save my family recipes',
    'a budget app to add all my expenses',
    'a list of my family birthdays with reminders',
    'una app para apuntar mis gastos todos los días',
    'una lista de tareas solo para mí',
    'мой личный дневник, куда я добавляю записи каждый день',
    'список покупок только для меня',
    'eine Einkaufsliste nur für mich',
    'alle meine Ausgaben eintragen und Diagramme sehen',
    'uma lista de tarefas só para mim',
    'mon journal personnel où j’ajoute mes notes',
    'una calcolatrice per tutti i giorni',
    'मेरे खर्चों का हिसाब रखने वाला ऐप',
    'aplikasi catatan pribadi untuk saya',
    'تطبيق لتسجيل مصاريفي الشخصية',
    'a snake game with a high score leaderboard',
    'a calculator everyone can use',
    'a portfolio site everyone can see',
];

test('shared requests in every question language get the group scope', () => {
    for (const p of SHARED) assert.equal(analyzeNeeds(p, { group: true }).scope, 'group', p);
});
test('private requests and near misses never get the group scope', () => {
    for (const p of PRIVATE) assert.notEqual(analyzeNeeds(p, { group: true }).scope, 'group', p);
    for (const p of PRIVATE) assert.equal(groupIntent(p), false, p);
});
test('without the shared-apps option nothing changes', () => {
    for (const p of SHARED) assert.notEqual(analyzeNeeds(p).scope, 'group', p);
});

// Sign-in stays when the request asks for it, in the words people use.
test('shared requests that ask for sign-in keep it', () => {
    for (const p of ['a team task board where everyone signs in with their email', 'a private chat for me and my friend, log in with Google', 'a family shopping list where everyone has their own account'])
        assert.equal(analyzeNeeds(p, { group: true }).identity, 'signin', p);
    for (const p of ['an inventory app for me and two employees, each with their own login', 'un club donde los miembros inician sesión con su cuenta'])
        assert.equal(analyzeNeeds(p, { group: true }).accounts, true, p);
    for (const p of ['a shared shopping list for my family', 'a lunch poll for my office']) assert.equal(analyzeNeeds(p, { group: true }).identity, 'name', p);
});

// 18 Dec bench: a Korean portfolio's "working contact form" kept messages in the browser. A contact form sends to the maker (an inbox).
test('a working contact form is something visitors send to the maker', () => {
    for (const p of ['a personal portfolio website with a working contact form', '다크 테마, 프로젝트 갤러리, 스킬 섹션, 그리고 작동하는 연락처 양식을 갖춘 개인 포트폴리오 웹사이트를 만드세요',
        'un portafolio con un formulario de contacto', 'une page avec un formulaire de contact', 'Webseite mit Kontaktformular', 'сайт-визитка с формой обратной связи', '个人网站，带联系表单', 'お問い合わせフォーム付きのサイト'])
        assert.equal(analyzeNeeds(p).pairs, true, p);
    for (const p of ['a contacts app to keep my phone contacts', 'a form builder app', 'a portfolio with a contact form, no backend'])
        assert.equal(analyzeNeeds(p).pairs, false, p);
});
