// Does a change request read as "something is broken, fix it" rather than a new wish? Used only for counting (how many changes per
// app are repairs): the answer is one boolean, the words are never stored. A word list, so it is a rough measure: compare like with
// like (the same function on the same kind of text), do not read single results as truth.

const PATTERNS = [
    // English
    /\b(fix|fixes|fixed|fixing|bug|bugs|buggy|broken|crash(es|ed|ing)?|glitch\w*|not working|stopped working|nothing (happens|shows|works)|(doesn'?t|does not|don'?t|do not|isn'?t|is not|won'?t|will not|can'?t|cannot|not) (work|load|open|start|show|appear|save|play|click|move|respond)(s|ing)?)\b/i,
    /\b(blank|white|black) (screen|page)\b/i,
    // Spanish, Portuguese, French, Italian, German
    /(arregl[ae]|arréglal|corrig[ei]|corrij[ae]|no funciona|no sirve|no (me )?(deja|carga|abre|aparece|guarda)|\bfalla\b|\bfallo\b)/i,
    /(conserta|consertar|corrig[ei]r?|arruma|não funciona|nao funciona|não (abre|carrega|aparece|salva)|travando|\bbugad)/i,
    /(répare|reparer|réparer|corrige[rz]?\b|ne (fonctionne|marche|s'ouvre) (pas|plus)|marche pas)/i,
    /(non funziona|non (si apre|carica|salva)|correggi|aggiusta)/i,
    /(funktioniert nicht|geht nicht|klappt nicht|\bfehler\b|repariere|\bbehebe?\b|kaputt)/i,
    // Russian, Ukrainian, Polish, Turkish
    /(исправ|почини|не работа|не открыва|не запуска|не загружа|ошибк|сломал|виправ|не працю|не відкрива|помилк)/i,
    /(napraw|nie działa|nie dziala|błąd|düzelt|çalışmıyor|calismiyor|açılmıyor|\bhata\b)/i,
    // Korean, Japanese, Chinese
    /(고쳐|고치|안\s?돼|안\s?되|안\s?됨|안\s?나와|안\s?나옴|안\s?보여|안\s?열려|안\s?눌|작동(이|하지)?\s?(안|않)|먹통|오류|버그|에러)/,
    /(直し|直して|動かない|動きません|動作しない|表示されない|開かない|バグ|エラー|不具合)/,
    /(修复|修復|修好|修一下|不能(用|玩|打开|点击|运行)|无法(使用|打开|点击|运行|显示)|無法(使用|打開|點擊|運行|顯示)|没反应|沒反應|没有反应|打不开|打不開|不工作|报错|報錯|错误|錯誤|闪退|閃退|白屏|黑屏)/,
    // Hindi (and in Latin letters), Arabic, Indonesian / Malay, Vietnamese, Thai, Tagalog
    /(ठीक कर|काम नहीं|चल नहीं|गड़बड़|त्रुटि|kaam nahi|kam nahi|theek kar|thik kar|nahi chal)/i,
    /(أصلح|اصلح|صلّح|تصليح|لا يعمل|لا تعمل|لايعمل|مش شغال|ما يشتغل|لا يفتح|خطأ|عطل)/,
    /(perbaiki|(tidak|gak|ga|nggak|tak) (bisa|berfungsi|jalan|muncul)|\brusak\b)/i,
    /(sửa lỗi|bị lỗi|không (hoạt động|chạy|mở được)|แก้ไขข้อผิดพลาด|ไม่ทำงาน|ใช้ไม่ได้|hindi gumagana|ayaw gumana|ayusin)/i,
];

export function isFixRequest(text) {
    if (typeof text !== 'string' || !text.trim()) return false;
    const s = text.slice(0, 2000).replace(/[’‘]/g, "'");
    return PATTERNS.some((p) => p.test(s));
}
