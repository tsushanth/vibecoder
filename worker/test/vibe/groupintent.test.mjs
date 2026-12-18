// Shared-data detection in every language the app asks questions in (the 16 Dec Russian family list was built as private lists).
// SHARED: a group adds to it together -> scope 'group'. PRIVATE: one person's data, including near misses -> never 'group'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeNeeds, groupIntent } from '../../lib/backendneeds.js';

export const SHARED = [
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
