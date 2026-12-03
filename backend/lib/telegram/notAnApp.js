// A whole message that is only a greeting, a yes/no, or a management word ("delete", "cancel", "help") is not an app
// description: building it spends a build and sends back an unrelated app. The bot answers with the help text instead.
// Exact whole-message matches only, so every longer description ("delete duplicates tool", "a hello world page") and every
// short app name ("calculator", "2048") still builds. Add a word here only if nobody could mean it as an app.
const WORDS = [
    // en
    'delete', 'delete app', 'delete all', 'remove', 'erase', 'cancel', 'stop', 'quit', 'exit', 'back', 'help', 'ok', 'okay', 'yes', 'no',
    'hi', 'hello', 'hey', 'thanks', 'thank you', 'can you talk',
    // ko
    '삭제', '삭제해', '삭제해줘', '삭제해 줘', '삭제해주세요', '삭제해 주세요', '지워', '지워줘', '지워 줘', '지워주세요', '취소', '중지', '정지', '그만',
    '도움말', '도움', '안녕', '안녕하세요', '네', '예', '아니', '아니요', '고마워', '감사합니다',
    // es, pt, it, fr, de, nl, ro
    'borrar', 'eliminar', 'cancelar', 'detener', 'parar', 'ayuda', 'hola', 'gracias', 'sí',
    'apagar', 'excluir', 'deletar', 'ajuda', 'oi', 'olá', 'obrigado', 'obrigada', 'não',
    'elimina', 'cancella', 'annulla', 'aiuto', 'ciao', 'grazie',
    'supprimer', 'annuler', 'arrêter', 'aide', 'bonjour', 'salut', 'merci', 'oui', 'non',
    'löschen', 'abbrechen', 'hilfe', 'hallo', 'danke', 'ja', 'nein',
    'verwijderen', 'annuleren', 'șterge', 'anulează', 'ajutor',
    // ru, uk, pl, cs, hu, el, sv, fi, tr
    'удалить', 'удали', 'отмена', 'стоп', 'помощь', 'привет', 'спасибо', 'да', 'нет',
    'видалити', 'скасувати', 'допомога', 'привіт', 'дякую',
    'usuń', 'anuluj', 'pomoc', 'cześć', 'smazat', 'zrušit', 'nápověda', 'ahoj', 'törlés', 'mégse', 'segítség',
    'διαγραφή', 'ακύρωση', 'βοήθεια', 'radera', 'avbryt', 'hjälp', 'hej', 'poista', 'peruuta', 'apua',
    'sil', 'iptal', 'yardım', 'merhaba',
    // id, ms, tl, vi, th, hi, ar
    'hapus', 'batal', 'bantuan', 'halo', 'hai', 'terima kasih', 'padam', 'burahin', 'tulong',
    'xóa', 'xoá', 'hủy', 'huỷ', 'trợ giúp', 'xin chào',
    'ลบ', 'ยกเลิก', 'ช่วยเหลือ', 'สวัสดี',
    'हटाएं', 'हटाओ', 'रद्द करें', 'मदद', 'नमस्ते',
    'حذف', 'إلغاء', 'مساعدة', 'مرحبا', 'شكرا',
    // ja, zh
    '削除', 'キャンセル', 'ヘルプ', 'こんにちは',
    '删除', '刪除', '取消', '帮助', '幫助', '你好', '谢谢', '謝謝',
];

// Letters, marks and digits only, lower case: "삭제!", "  OK. " and "Delete 🙏" compare like the bare word.
// Invisible code points (the emoji variation selector, joiners) are marks too, so they go first.
const normalize = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const SET = new Set(WORDS.map(normalize));

/** True when the message cannot be an app description, including one with no letters or digits at all (emoji, "??"). */
export function isNotAnAppDescription(text) {
    const s = normalize(text);
    return !s || SET.has(s);
}
