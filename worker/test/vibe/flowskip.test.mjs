import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SKIP, ADD } from '../../lib/flowcheck.js';

// The self-test presses an app's buttons to try it. It must never press a delete or clear button, in any language:
// a Hindi shared list once had its test entry removed by its own "हटाएँ" (remove) button and was reported broken.
test('delete and clear buttons are skipped in the languages the apps are built in', () => {
    for (const label of ['Delete', 'Remove item', 'Milk हटाएँ', 'Удалить', 'очистить список', 'Hapus', 'حذف', 'إزالة العنصر', 'Sil', 'Kaldır', '削除', '삭제', '删除', 'Apagar', 'Elimina', 'Rimuovi', 'Effacer', 'Retirer', 'Entfernen', 'Liste leeren', 'Borrar', 'Supprimer', 'Löschen', '×']) {
        assert.ok(SKIP.test(label), label);
    }
});

test('add and save buttons are still pressed', () => {
    for (const label of ['Add', 'जोड़ें', 'Добавить', 'Tambah', 'إضافة', 'Ekle', '追加', '추가', '添加', 'Añadir', 'Adicionar', 'Ajouter', 'Hinzufügen', 'Aggiungi', 'Save', 'Vote', 'Simpan', 'Kaydet']) {
        assert.ok(!SKIP.test(label), label);
    }
    assert.ok(ADD.test('Add'));
});
