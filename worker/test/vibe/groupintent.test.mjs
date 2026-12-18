// Shared-data detection in every language the app asks questions in (the 16 Dec Russian family list was built as private lists).
// SHARED: a group adds to it together -> scope 'group'. PRIVATE: one person's data, including near misses -> never 'group'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeNeeds, groupIntent } from '../../lib/backendneeds.js';

export const SHARED = [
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
