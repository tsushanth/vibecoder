// The "data stays on this phone" notice. When a request asks for accounts or for data that follows a person or is shared
// (lib/backendneeds.js) and the delivered app still keeps everything in the browser (no vibe.auth + vibe.db + schema), the app
// says so in a short bar at the top of index.html, and the creator's build notes say so too. Deterministic: no model call.
// The language is guessed from the request's own words (script, then common words); anything unclear gets English.
// Translations were written by hand without native review.

export const NOTICE_ID = 'vibe-device-notice';
const START = `<!-- ${NOTICE_ID} -->`;
const END = `<!-- /${NOTICE_ID} -->`;

export const NOTICES = Object.freeze({
    en: ['This app saves your data only on this device. It is not shared with other people and does not move to your other devices.', 'Close'],
    es: ['Esta app guarda tus datos solo en este dispositivo. No se comparten con otras personas ni pasan a tus otros dispositivos.', 'Cerrar'],
    pt: ['Este app salva seus dados apenas neste dispositivo. Eles não são compartilhados com outras pessoas nem passam para seus outros dispositivos.', 'Fechar'],
    fr: ["Cette application enregistre vos données uniquement sur cet appareil. Elles ne sont pas partagées avec d'autres personnes et ne passent pas sur vos autres appareils.", 'Fermer'],
    de: ['Diese App speichert deine Daten nur auf diesem Gerät. Sie werden nicht mit anderen geteilt und nicht auf deine anderen Geräte übertragen.', 'Schließen'],
    it: ['Questa app salva i tuoi dati solo su questo dispositivo. Non vengono condivisi con altre persone e non passano sugli altri tuoi dispositivi.', 'Chiudi'],
    nl: ['Deze app bewaart je gegevens alleen op dit apparaat. Ze worden niet met anderen gedeeld en gaan niet mee naar je andere apparaten.', 'Sluiten'],
    pl: ['Ta aplikacja zapisuje Twoje dane tylko na tym urządzeniu. Nie są udostępniane innym osobom i nie przenoszą się na Twoje inne urządzenia.', 'Zamknij'],
    tr: ['Bu uygulama verilerini yalnızca bu cihazda saklar. Başka kişilerle paylaşılmaz ve diğer cihazlarına aktarılmaz.', 'Kapat'],
    id: ['Aplikasi ini menyimpan data Anda hanya di perangkat ini. Data tidak dibagikan dengan orang lain dan tidak pindah ke perangkat Anda yang lain.', 'Tutup'],
    vi: ['Ứng dụng này chỉ lưu dữ liệu của bạn trên thiết bị này. Dữ liệu không được chia sẻ với người khác và không chuyển sang các thiết bị khác của bạn.', 'Đóng'],
    ru: ['Это приложение хранит ваши данные только на этом устройстве. Они не передаются другим людям и не переносятся на другие ваши устройства.', 'Закрыть'],
    uk: ['Цей застосунок зберігає ваші дані лише на цьому пристрої. Вони не передаються іншим людям і не переносяться на інші ваші пристрої.', 'Закрити'],
    ar: ['يحفظ هذا التطبيق بياناتك على هذا الجهاز فقط. لا تتم مشاركتها مع أشخاص آخرين ولا تنتقل إلى أجهزتك الأخرى.', 'إغلاق'],
    fa: ['این برنامه داده‌های شما را فقط روی همین دستگاه نگه می‌دارد. با دیگران به اشتراک گذاشته نمی‌شود و به دستگاه‌های دیگر شما منتقل نمی‌شود.', 'بستن'],
    he: ['האפליקציה שומרת את הנתונים שלך רק במכשיר הזה. הם לא משותפים עם אנשים אחרים ולא עוברים למכשירים האחרים שלך.', 'סגירה'],
    hi: ['यह ऐप आपका डेटा सिर्फ़ इसी डिवाइस पर सहेजता है। यह दूसरे लोगों के साथ साझा नहीं होता और आपके दूसरे डिवाइस पर नहीं जाता।', 'बंद करें'],
    th: ['แอปนี้บันทึกข้อมูลของคุณไว้ในอุปกรณ์นี้เท่านั้น ข้อมูลจะไม่ถูกแชร์กับคนอื่นและจะไม่ย้ายไปยังอุปกรณ์อื่นของคุณ', 'ปิด'],
    ja: ['このアプリはデータをこの端末にだけ保存します。ほかの人とは共有されず、お使いのほかの端末にも移りません。', '閉じる'],
    ko: ['이 앱은 데이터를 이 기기에만 저장합니다. 다른 사람과 공유되지 않으며 다른 기기로 옮겨지지 않습니다.', '닫기'],
    zh: ['此应用仅将你的数据保存在这台设备上。数据不会与他人共享，也不会同步到你的其他设备。', '关闭'],
});
const RTL = new Set(['ar', 'fa', 'he']);

// Common short words per Latin-script language: a language wins with at least 2 hits and more than any other.
const WORDS = {
    en: ['the', 'and', 'with', 'for', 'that', 'app', 'where', 'can', 'my', 'their', 'make', 'build', 'create', 'users', 'each'],
    es: ['el', 'la', 'los', 'las', 'que', 'con', 'para', 'una', 'del', 'por', 'mis', 'sus', 'donde', 'puedan', 'crea', 'haz', 'quiero', 'usuarios', 'cada', 'un', 'en', 'mi', 'y', 'juego', 'aplicación'],
    pt: ['o', 'os', 'as', 'que', 'com', 'para', 'uma', 'do', 'da', 'dos', 'das', 'meus', 'onde', 'possam', 'crie', 'faça', 'quero', 'usuários', 'cada', 'não', 'você', 'um', 'em', 'no', 'na', 'meu', 'minha', 'jogo', 'aplicativo'],
    fr: ['le', 'la', 'les', 'des', 'que', 'avec', 'pour', 'une', 'du', 'mes', 'leurs', 'où', 'puissent', 'crée', 'créer', 'fais', 'je', 'veux', 'utilisateurs', 'chaque', 'et', 'mon', 'ma', 'sur', 'au', 'aux', 'application', 'jeu'],
    de: ['der', 'die', 'das', 'und', 'mit', 'für', 'eine', 'ein', 'den', 'meine', 'wo', 'können', 'erstelle', 'baue', 'ich', 'möchte', 'nutzer', 'benutzer', 'jeder', 'jede'],
    it: ['il', 'lo', 'gli', 'le', 'che', 'con', 'per', 'una', 'un', 'del', 'della', 'miei', 'dove', 'possano', 'crea', 'fai', 'voglio', 'utenti', 'ogni', 'e', 'di', 'gioco'],
    // 'de' and 'en' are as common in Spanish, Portuguese and French: they decide nothing for Dutch
    nl: ['het', 'een', 'met', 'voor', 'van', 'mijn', 'waar', 'kunnen', 'maak', 'bouw', 'ik', 'wil', 'gebruikers', 'elke', 'die', 'spel', 'kinderen'],
    pl: ['i', 'z', 'dla', 'na', 'że', 'który', 'która', 'moje', 'gdzie', 'mogą', 'stwórz', 'zrób', 'chcę', 'użytkownicy', 'każdy', 'aplikację'],
    tr: ['ve', 'bir', 'ile', 'için', 'bu', 'olan', 'benim', 'nerede', 'yap', 'oluştur', 'istiyorum', 'kullanıcılar', 'her', 'uygulama'],
    id: ['dan', 'yang', 'dengan', 'untuk', 'ini', 'saya', 'di', 'bisa', 'dapat', 'buat', 'buatkan', 'aplikasi', 'pengguna', 'setiap', 'ingin', 'mau'],
};
const VI_MARKS = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/giu;

/** A language code from NOTICES for the person's own words; 'en' when unclear. */
export function noticeLanguage(words) {
    const s = typeof words === 'string' ? words.slice(0, 4000) : '';
    const count = (re) => (s.match(re) || []).length;
    const scripts = {
        ko: count(/[가-힯]/g), ja: count(/[぀-ヿ]/g), han: count(/[㐀-鿿]/g),
        arabic: count(/[؀-ۿ]/g), he: count(/[֐-׿]/g), th: count(/[฀-๿]/g),
        hi: count(/[ऀ-ॿ]/g), cyr: count(/[Ѐ-ӿ]/g), latin: count(/[a-zà-ÿ]/gi),
    };
    const [top, n] = Object.entries(scripts).sort((a, b) => b[1] - a[1])[0];
    if (n === 0) return 'en';
    if (top !== 'latin' || scripts.latin < n) {
        if (top === 'han') return scripts.ja > 0 ? 'ja' : 'zh';
        if (top === 'arabic') return /[پچژگکی]/u.test(s) ? 'fa' : 'ar';
        if (top === 'cyr') return /[іїєґ]/iu.test(s) ? 'uk' : 'ru';
        if (top !== 'latin') return top;
    }
    if (count(VI_MARKS) >= 2) return 'vi';
    const tokens = s.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
    // letters only one language uses settle a near tie (ã/õ Portuguese, ñ/¿/¡ Spanish, è/ê/œ French)
    const marks = { pt: count(/[ãõ]/giu), es: count(/[ñ¿¡]/giu), fr: count(/[èêëœ]/giu) };
    let best = 'en', bestHits = 0, second = 0;
    for (const [lang, list] of Object.entries(WORDS)) {
        const set = new Set(list);
        const hits = tokens.filter((t) => set.has(t)).length + (marks[lang] ? 1 : 0);
        if (hits > bestHits) { second = bestHits; bestHits = hits; best = lang; } else if (hits > second) second = hits;
    }
    return bestHits >= 2 && bestHits > second ? best : 'en';
}

const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The bar's HTML for one language (fixed text, never model output). */
export function noticeHtml(lang) {
    const code = Object.prototype.hasOwnProperty.call(NOTICES, lang) ? lang : 'en';
    const [text, close] = NOTICES[code];
    const dir = RTL.has(code) ? 'rtl' : 'ltr';
    return `${START}<div id="${NOTICE_ID}" role="note" lang="${code}" dir="${dir}" style="position:relative;margin:0;padding:8px 12px;padding-inline-end:40px;background:#fff8e1;color:#4a3500;font:13px/1.4 system-ui,-apple-system,sans-serif;border-bottom:1px solid #e9cf7a">${esc(text)}<button type="button" aria-label="${esc(close)}" onclick="this.parentNode.remove()" style="position:absolute;top:4px;inset-inline-end:6px;border:0;background:none;color:inherit;font-size:20px;line-height:1;padding:2px 6px;cursor:pointer">&times;</button></div>${END}`;
}

const indexPath = (files) => Object.keys(files || {}).find((p) => p.replace(/^\.?\//, '') === 'index.html');
export const hasDeviceNotice = (files) => { const p = indexPath(files); return !!p && typeof files[p] === 'string' && files[p].includes(START); };

/** files with the bar at the top of index.html's body. An app that already has it keeps its own (first) language. */
export function addDeviceNotice(files, lang) {
    const p = indexPath(files);
    if (!p || typeof files[p] !== 'string') return { files, added: false };
    if (files[p].includes(START)) return { files, added: false, present: true };
    const html = files[p];
    const body = html.match(/<body\b[^>]*>/i);
    const bar = noticeHtml(lang);
    const out = body ? html.slice(0, body.index + body[0].length) + bar + html.slice(body.index + body[0].length) : bar + html;
    return { files: { ...files, [p]: out }, added: true };
}

/** files without the bar (an app that now keeps its data on the platform). */
export function removeDeviceNotice(files) {
    const p = indexPath(files);
    if (!p || typeof files[p] !== 'string' || !files[p].includes(START)) return { files, removed: false };
    const re = new RegExp(`${START}[\\s\\S]*?${END.replace(/\//g, '\\/')}`, 'g');
    return { files: { ...files, [p]: files[p].replace(re, '') }, removed: true };
}

/** The creator's build notes with the notice sentence added to "changed" (in the notice's language), or the notes unchanged. */
export function withDeviceNote(notes, record) {
    if (!record?.deviceOnly || !record.notice) return notes;
    const [text] = NOTICES[record.notice] || NOTICES.en;
    if (!notes) return { changed: text };
    if (typeof notes.changed === 'string' && notes.changed.includes(text)) return notes;
    return { ...notes, changed: notes.changed ? `${notes.changed} ${text}` : text };
}
