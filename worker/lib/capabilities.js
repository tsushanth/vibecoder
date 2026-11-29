// Capability planning for a build request: does the prompt need accounts or data shared between people (the platform backend:
// vibe.auth + vibe.db), and does it ask for something the platform cannot do at all (push notifications, email or SMS to other
// people)? Deterministic and free: no model call, nothing is stored, and the prompt text never leaves this module (only codes do).
//
// Why this exists: the model was only told "use the backend when the value depends on data that must follow a person" and 42 of 52
// November prompts that asked for accounts or a shared database came back as a localStorage app with nothing said about it. The
// generation prompt gets a mandatory backend block when this module detects the need, a gate sends one fix pass back when the
// draft ignored it, and when the backend cannot be used (platform off, model ignored the block twice, capability missing) the app
// ships as a working device-only app with a visible notice in the creator's language instead of silently degrading.
import { backendFindings, findingProblems, actionable } from './backendhonesty.js';

// Terms in scripts without spaces or with attached prefixes (CJK, Arabic, Hebrew, Devanagari) match anywhere; the rest must start a word.
const UNBOUNDED = /[\u0600-\u06ff\u0900-\u097f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const word = (terms) => {
    const open = terms.filter((t) => UNBOUNDED.test(t));
    const bound = terms.filter((t) => !UNBOUNDED.test(t));
    return new RegExp(`(?<![\\p{L}\\p{N}])(?:${bound.join('|')})${open.length ? `|(?:${open.join('|')})` : ''}`, 'iu');
};

// ---------------------------------------------------------------------------------------------------------------------------
// Signals. Prefix matching (no trailing boundary) so inflections match. Terms were chosen for precision: a word that is common
// in apps that need nothing (chat with an AI, "account" in a budget tracker, "registrar" = record in Spanish) is left out.
// ---------------------------------------------------------------------------------------------------------------------------
const ACCOUNT_TERMS = [
    // en
    'log ?in\\b', 'sign[ -]?in\\b', 'sign[ -]?up (and|&|/) (log|sign)', 'users? (can |to |must )?sign[ -]?up', 'register(ed)? (users?|account|as)', 'registration\\b', '(user|member|customer|student|personal) accounts?', 'create (an |my )?account', 'authenticat', 'members?[- ](only|area)', 'with (user |their own |personal |separate |individual )?accounts?(?=\\s*(?:$|[.,;!?]|so\\b|where\\b|that\\b|for (?:each|every|all) (?:user|person|member)))', '(have|has|get) (their )?own accounts?',
    // es
    'iniciar sesi', 'inicio de sesi', 'registrarse', 'se registr', 'registro de usuario', 'crear (una )?cuenta', 'cuentas? de usuario', 'autenticaci',
    // pt
    'fazer login', 'login\\b', 'cria(m|r)? (uma |sua )?conta', 'cadastro de (usu|clientes)', 'fazer cadastro', 'contas? de usu', 'autentica(ç|c)',
    // fr / de
    'se connecter', 'connexion\\b', "s'inscrire", 'inscription\\b', 'cr(é|e)er (un )?compte', 'comptes? utilisateur', 'authentification', 'anmeld', 'einlogg', 'registrier', 'benutzerkonto', 'konto erstellen',
    // ar / fa
    'يسجل(ون|وا)? ?(ال)?دخول', 'تسجيل ?(ال)?دخول', '(إ|ا)نشاء (ال)?حساب', 'حسابات? (ال)?(مستخدم|شخصي)', 'ورود (به|با)', 'ثبت ?نام', 'حساب کاربری', 'لاگین',
    // hi
    'लॉग ?इन', 'लॉगिन', 'साइन ?(इन|अप)', 'साइन-?(इन|अप)', 'रजिस्टर', 'अकाउंट', 'खाता बना', 'यूज़र अकाउंट',
    // ru / tr / id
    'войти\\b', 'вход[\\p{L}\\p{M}]* (в|по)', 'аккаунт', 'личн[\\p{L}\\p{M}]* кабинет', 'логин', 'авториз', 'регистраци', 'создать (аккаунт|учетн)', 'giriş yap', 'oturum a(ç|c)', 'kay(ı|i)t ol', 'üye ol', 'üyelik', 'üye giriş', 'hesap olu(ş|s)tur', 'kullan(ı|i)c(ı|i) hesab', 'masuk (ke )?akun', 'daftar akun', 'buat akun', 'akun\\b', 'dengan login', 'mendaftar', 'registrasi', 'akun pengguna',
    // zh / ja / ko
    '登录', '登入', '注册', '账号', '帐号', 'ログイン', '会員登録', 'サインイン', '로그인', '회원가입', '계정',
];
const SHARED_TERMS = [
    // en
    'shared\\b', 'share (it |them |data |the )?(with|between) ', 'everyone (can|sees?|reads?|votes?|to)', 'all (the )?users', 'other users', 'multiple users', 'multi-?user', 'multi-?player', '(online |our |the |a )?community (board|forum|wall|feed|chat|posts?|members?|app|platform)', 'online community', 'message board', 'bulletin board', 'guest ?book', 'forum\\b', 'group (chat|expenses?)', 'chat (room|between|with (friends|other|users))', 'across (all )?(my )?devices', 'syncs? (across|between|with (my |the |your )?(other |all )?(devices?|phones?|cloud|account|server)|to (the )?cloud|(my |the |your )?(data|notes|tasks|progress|entries|todos?|lists?)\\b)', 'synchroni[sz](e|es|ed|ing|ation) (across|between|(my |the |your )?(data|notes|tasks|progress|entries|todos?|lists?)\\b)', 'cloud sync', 'in the cloud', 'cloud (database|storage|sync)', '(shared|online|cloud) database', 'backend\\b', 'real-?time (chat|updates?|collab|sync|multi|data|database|messag)', 'live (chat|updates?)', 'leave (a )?(message|comment)s?', 'visitors? (can )?(leave|post|write)', 'split(ting)? (the )?(bill|expenses?|costs?)',
    // es
    'compartid', 'compart(ir|en|an|ido) (con|entre)', 'todos (ven|pueden|votan|leen)', 'todos los (usuarios|miembros|alumnos)', 'otros usuarios', 'varios usuarios', 'multijugador', 'comunidad', 'tablero (de|comunitario)', 'foro\\b', 'libro de visitas', 'chat (grupal|entre|en tiempo)', 'gastos (del |de un |en )?grupo', 'grupo de (amigos|viaje|trabajo)', 'sincroniz[\\p{L}\\p{M}]* (mis |tus |los |las |entre )?(datos|notas|dispositivos|tareas|listas?)', 'en la nube', 'chat en tiempo real', 'dividir (los )?gastos',
    // pt
    'compartilh', 'todos (veem|podem)', 'outros usu', 'v(á|a)rios usu', 'multijogador', 'comunidade', 'mural\\b', 'f(ó|o)rum\\b', 'livro de visitas', 'chat (em grupo|entre)', 'na nuvem', 'chat em tempo real', 'dividir (as )?despesas',
    // fr / de
    'partag(er|é|e )', 'tout le monde', 'tous (peuvent|voient)', 'autres utilisateurs', 'communaut(é|e) (en ligne|de)', 'livre d.or', 'base de donn(é|e)es partag', 'chat en temps r(é|e)el', 'geteilt', 'teilen mit', 'alle (k(ö|o)nnen|sehen)', 'andere nutzer', 'g(ä|a)stebuch', 'echtzeit-?(chat|nachricht)', 'gemeinsame datenbank', 'gemeinsam', 'gemeinsame',
    // ar / fa
    'مشترك', 'تقسيم (ال)?(مصاريف|مصروفات|فواتير|نفقات|تكاليف)', 'مصاريف (ال)?(أصدقاء|اصدقاء|مجموعة|عائلة)', 'مشترک', 'اشتراک', 'الجميع', 'مجتمع', 'لوحة (إعلانات|مجتمع|رسائل)', 'دردشة (جماعية|بين)', 'قاعدة بيانات', 'سحابة', 'مزامنة (ال)?(بيانات|ملاحظات|أجهزة|بين)', 'مستخدمين آخرين', 'سجل الزوار', 'منتدى', 'اشتراک', 'همه می',
    // hi
    'सब ?(लोग|की|को)', 'सभी (लोग|यूज़र|उपयोगकर्ता)', 'साझा', 'दोस्तों के साथ', 'ग्रुप (खर्च|चैट|में)', 'खर्च[\\p{L}\\p{M}]* (बाँट|बांट)', 'कम्युनिटी', 'बोर्ड', 'ग्रुप चैट', 'डेटाबेस', 'क्लाउड', 'रीयल ?टाइम', 'दूसरे (लोग|यूज़र)', 'गेस्टबुक', 'फोरम',
    // ru / tr / id
    'общ(ий|ая|ее|ие|ая)', 'все (могут|видят|пользователи)', 'другие пользователи', 'сообщество', 'форум', 'гостевая книга', 'облак', 'синхронизир[\\p{L}\\p{M}]* (данные|заметки|между)', 'база данных', 'доска (объявлений|сообщений)', 'общ[\\p{L}\\p{M}]* (расход|трат|бюджет|списк|заметк|задач|календар|чат|доступ|фото)', 'совместн', 'вместе с (друзь|коллег|семь)', 'payla(ş|s)', 'herkes', 'di(ğ|g)er kullan', 'topluluk', 'ziyaret(ç|c)i defteri', 'bulut', 'senkron[\\p{L}\\p{M}]* (veri|not|cihaz)', 'veritaban', 'ortak[\\p{L}\\p{M}]* (harcama|gider|liste|hesap|b(ü|u)tçe|al(ı|i)(ş|s)veri(ş|s))', 'arkada(ş|s)[\\p{L}\\p{M}]* (ile|la|le) (ortak|payla|birlikte)', 'bagikan', 'dibagikan', 'semua orang', 'pengguna lain', 'komunitas', 'buku tamu', 'sinkron[\\p{L}\\p{M}]* (data|antar|ke )', 'basis data',
    // zh / ja / ko
    '共享', '所有人', '其他用户', '社区(论坛|留言|板|成员)', '留言板', '论坛', '云端', '同步(数据|笔记|到云|多设备|设备)', '数据库', '实时(聊天|消息|协作)', '多人', '共有', 'みんな', '他のユーザー', '掲示板', 'ゲストブック', 'クラウド', '(データ|クラウド|端末|デバイス)を?同期', 'データベース', 'リアルタイム(チャット|メッセージ|共有)', '공유', '다른 사용자', '커뮤니티 (게시판|사이트|앱)', '게시판', '방명록', '클라우드', '(데이터|기기|클라우드).{0,6}동기화', '데이터베이스', '실시간 (채팅|메시지)',
];
// A customer interacting with the business's orders or bookings, and students with a teacher, are shared data even when no
// "shared" word appears.
const CUSTOMER = ['customers?', 'clients?', 'clientes?', 'clients\\b', 'عملاء', 'زبائن', 'ग्राहक', 'клиент', 'müşteri', 'pelanggan', '客户', '顾客', '고객', 'お客'];
const ORDERS = ['orders?\\b', 'bookings?\\b', 'appointments?', 'reservations?', 'pedidos?', 'reservas?', 'agend', 'commandes?', 'r(é|e)serv', 'rendez', 'طلب', 'حجز', 'ऑर्डर', 'बुकिंग', 'заказ', 'бронир', 'sipariş', 'rezervasyon', 'randevu', 'pesan', 'reservasi', 'janji', '订单', '预约', '预订', '주문', '예약', '注文', '予約'];
const STUDENT = ['students?', 'alumnos?', 'alunos?', '(é|e)l(è|e)ves?', 'طلاب', 'الطلاب', 'छात्र', 'विद्यार्थी', 'ученик', 'учащ', 'öğrenci', 'siswa', '学生', '학생', '生徒'];
const TEACHER = ['teachers?', 'profesor', 'maestr', 'professor', 'enseignant', 'المعلم', 'معلم', 'शिक्षक', 'учител', 'öğretmen', 'guru\\b', '老师', '교사', '선생', '先生'];
// Who may read the data. The platform has no creator/admin role and no group concept: a table is readable by its author only
// ("owner"), by anyone including signed-out visitors ("public_read"), or by every signed-in person ("authenticated", which anyone
// can become with an email address). So a request is only built on the backend when the data is the person's own (personal) or
// meant for the whole world (public). When one person must see other people's private rows (a shop owner reading orders, a
// teacher reading scores, a group reading each other's expenses) nothing safe exists yet: that request ships device-only, with notice.
const OVERVIEW_TERMS = [
    'groups?\\b', 'friends\\b', 'family\\b', 'team\\b', 'roommates?', 'staff\\b', 'admins?\\b', 'owes?\\b', 'who owes', 'multi-?player', 'multi-?user', 'players join', '(all|every)(one.s| the)? (orders|bookings|appointments|reservations|scores|results|students|entries|messages from)', 'see (all|everyone)', '(dashboard|panel|view) (for|of) (the )?(owner|teacher|manager|admin)',
    'grupo\\b', 'grupos\\b', 'amigos\\b', 'familia\\b', 'equipo\\b', 'compa(ñ|n)eros', 'multijugador', 'todas las (reservas|pedidos|citas)', 'ver todos', 'todos ven', 'dividir (los )?gastos',
    'amigos\\b', 'fam(í|i)lia\\b', 'equipe\\b', 'multijogador', 'todas as (reservas|encomendas|compras)', 'todos (veem|podem ver)', 'dividir (as )?despesas', 'professor.{0,40}(v(ê|e)|notas)',
    'groupe\\b', 'amis\\b', 'famille\\b', '(é|e)quipe\\b', 'gruppe\\b', 'freunde\\b', 'familie\\b', 'tout le monde (voit|peut voir)', 'alle (sehen|k(ö|o)nnen sehen)',
    'المجموعة', 'مجموعة', 'الأصدقاء', 'العائلة', 'الفريق', 'جميع الطلبات', 'درجات جميع', 'يرى الجميع', 'ग्रुप', 'दोस्तों', 'परिवार', 'सारे ऑर्डर', 'सभी ऑर्डर', 'группа', 'друзья', 'семья', 'команда', 'все заказы', 'все (видят|пользователи)', 'grup\\b', 'arkada(ş|s)', 'aile\\b', 'ekip\\b', 'teman\\b', 'keluarga', 'tim\\b', '小组', '群', '朋友', '家人', '团队', 'グループ', '友達', '家族', 'チーム', '그룹', '친구', '가족', '팀',
];
// Words that only ask for the person's own data to follow them (not for sharing with other people).
const SYNC_TERMS = ['syncs?\\b', 'synchroni[sz]', 'in the cloud', 'cloud (database|storage|sync)', 'across (all )?(my )?devices', 'backend\\b', 'sincroniz', 'en la nube', 'na nuvem', 'مزامنة', 'سحابة', 'قاعدة بيانات', 'क्लाउड', 'डेटाबेस', 'облак', 'синхрониз', 'база данных', 'bulut', 'senkron', 'veritaban', 'sinkron', 'basis data', '云端', '同步', '数据库', 'クラウド', '同期', 'データベース', '클라우드', '동기화', '데이터베이스'];
// Extra wording, used only with the extended option (analyzeNeeds): requests the base terms miss. Every term needs a sign of data or of
// other people; the bare phrases "works on any device", "change phone", "save it online" are NOT signs (they are common in prompts that need nothing).
const EXT_ACCOUNT_TERMS = ['with (user |their own |personal |separate |individual )?accounts?\\b', 'accounts? (and|&|with) (sync|cloud|backup)'];
const EXT_SHARED_TERMS = [
    'all (the )?players', 'players (share|compete|see|join)', '(every|all)(one| of us| the (family|kids|people|players)) .{0,30}(update|edit|add to|check off|see)', 'everyone (in|at) (the|my|our) (house|home|family|team|office|class|group|club)',
    'users can (post|add|upload|submit|share|write|create|vote|comment)', '(?<!ai )(?<!ai-powered )(?<!bot )chat (app|room|rooms|application)\\b', 'chat (between|with) (users|friends|members|players)',
    'todos los jugadores', 'los usuarios (pueden|podr(á|a)n) (publicar|subir|compartir)', 'todos os jogadores', 'os usu(á|a)rios podem (postar|publicar|compartilhar)',
];
const EXT_PUBLIC_TERMS = ['leaderboards?', 'high ?scores? (table|board|list)', 'global (ranking|rank|scoreboard|leaderboard)', 'users can post', 'wall of'];
// "my data on my other devices": a device phrase AND a sign that the person's own data is meant, in the same sentence. Without the data sign
// ("a calculator that works on both my devices", "my phone and laptop battery tracker", "tips for when I lose my phone") nothing is needed.
const DEVICE_PHRASE = /(?:\b(?:all|any|every|each|both|other|another|a different|multiple|several|a second|a new)\s+(?:of\s+)?(?:my |our |your )?(?:devices?|phones?|computers?|laptops?|tablets?)\b|\b(?:between|across) (?:my |our |all )?(?:devices|phone and (?:my )?(?:laptop|computer|tablet|pc))|\bmy phone and (?:my )?(?:laptop|computer|tablet|pc)\b|\bmy (?:laptop|computer|tablet|pc) and (?:my )?phone\b|\b(?:to|in|on|from) the cloud\b|\bcloud (?:sync|backup|storage)\b|\bonline backup\b|\bsave (?:my|our) [a-z ]{3,30}? online\b|en (?:todos|mis) (?:mis )?dispositivos|desde (?:otro|cualquier) dispositivo|em todos os meus dispositivos|de (?:outro|qualquer) dispositivo|sur tous mes appareils|auf allen meinen ger(?:ä|a)ten)/iu;
const OWN_DATA = /\b(?:my|our) (?:own |[a-z]{3,12} )?(?:notes?|data|entries|entry|progress|lists?|tasks?|to-?dos?|habits?|workouts?|journal|diary|recipes?|expenses?|budget|bookmarks?|files?|photos?|documents?|scores?|records?|contacts?|schedule|appointments?|reminders?|logs?|history|playlists?|goals?|streaks?)\b|\b(?:save|store|keep|back ?up|sync) (?:my|our) (?:data|stuff|work)\b|\b(?:data|progress|notes|entries) (?:is |are )?(?:saved|stored|kept|available|synced)\b|\b(?:mis|mi) (?:notas|datos|tareas)\b|\b(?:minhas|meus) (?:notas|dados|tarefas)\b/iu;
/** True when one sentence both names several devices (or the cloud) and means the person's own data. */
export function deviceSyncIntent(text) {
    for (const sentence of String(text).split(/[.!?\n;]+/)) if (sentence.length < 600 && DEVICE_PHRASE.test(sentence) && OWN_DATA.test(sentence)) return true;
    return false;
}
// Content the person clearly wants the world to read.
const PUBLIC_TERMS = ['guest ?book', 'community', 'message board', 'bulletin board', 'forum\\b', 'visitors? (can )?(leave|post|write)', 'public (feed|board|wall|posts?)', 'everyone can (read|see|post)', 'libro de visitas', 'comunidad', 'foro\\b', 'tablero (de|comunitario)', 'f(ó|o)rum\\b', 'mural\\b', 'comunidade', 'livre d.or', 'communaut', 'g(ä|a)stebuch', 'منتدى', 'مجتمع', 'لوحة (إعلانات|مجتمع|رسائل)', 'سجل الزوار', 'कम्युनिटी', 'बोर्ड', 'फोरम', 'гостевая книга', 'сообщество', 'форум', 'доска (объявлений|сообщений)', 'topluluk', 'komunitas', 'buku tamu', '社区', '留言板', '论坛', '掲示板', 'ゲストブック', '커뮤니티', '게시판', '방명록'];

// An explicit "no" to the backend wins.
const NEGATORS = [
    '(no|without|zero) (a )?(log ?in|sign|account|database|backend|internet|server|cloud)', 'offline', '(local|device)[- ]only', 'log ?in[- ]?(free|less)', 'sign[- ]?(in|up)[- ]?(free|less)', 'no[- ]?log ?in', 'without (logging|signing) (in|up)', 'account[- ]?(free|less)', 'only (on|in) (my|this|the) (phone|device)',
    'sin (cuenta|login|registro|iniciar|internet|base de datos|nube)', 'sem (login|conta|cadastro|internet|nuvem)', 'sans (compte|connexion|internet)', 'ohne (anmeldung|konto|internet)',
    'بدون (تسجيل|حساب|إنترنت|انترنت)', 'बिना (लॉग|अकाउंट|इंटरनेट)', 'без (регистрации|аккаунта|интернета)', 'tanpa (login|akun|internet)',
];
const PUSH_TERMS = ['push\\b', 'notifications?\\b', 'notificaci', 'notifica(ç|c)', 'benachrichtig', 'إشعار', 'اشعار', 'تنبيه', 'اعلان', 'नोटिफ', 'पुश', 'уведомл', 'bildirim', 'notifikasi', 'pemberitahuan', '推送', '通知', 'プッシュ', '푸시', '알림'];
const MESSAGING_TERMS = [
    '(send|sends|sending) (an? |the |them |my )?(e-?mails?|sms|text messages?|emails)', 'e-?mails? (my|the|your|them|everyone|customers?|family|friends|users|parents)', 'text (my|the|your) (family|friends|customers?|parents)',
    'env(i|í)(ar|a|e|en|o)? (un |el |los |una )?(correos?|e-?mails?|mensajes?|sms)', 'enviar (e-?mails?|mensagens?|sms)', 'envoyer (un |des )?(e-?mails?|messages?|sms)', 'e-?mails? senden', 'nachrichten? senden', 'sms senden',
    'إرسال (بريد|رسال|رسائل|إيميل|ايميل)', 'ईमेल भेज', 'एसएमएस', 'संदेश भेज', 'отправ(ить|лять|ляет) (письм|сообщен|email|смс)', 'e-?posta g(ö|o)nder', 'mesaj g(ö|o)nder', 'kirim (email|pesan|sms)', '发送(邮件|短信|消息)', 'メールを送', '이메일(을)? 보내', '문자',
];

const R = {
    accounts: word(ACCOUNT_TERMS), shared: word(SHARED_TERMS), customer: word(CUSTOMER), orders: word(ORDERS), student: word(STUDENT), teacher: word(TEACHER),
    sync: word(SYNC_TERMS), extAccount: word(EXT_ACCOUNT_TERMS), extShared: word(EXT_SHARED_TERMS), extPublic: word(EXT_PUBLIC_TERMS), negators: word(NEGATORS), overview: word(OVERVIEW_TERMS), public: word(PUBLIC_TERMS), push: word(PUSH_TERMS), messaging: word(MESSAGING_TERMS),
};

const clean = (s) => String(s ?? '').normalize('NFKC').slice(0, 4000);

/**
 * @returns {{ accounts: boolean, shared: boolean, backend: boolean, scope: 'none'|'personal'|'public'|'overview', push: boolean, messaging: boolean, unsupported: string[], lang: string }}
 * backend is true when the request needs accounts or data shared between people and does not say it must work without them.
 * scope: personal = each person's own data (owner tables), public = posts for the whole world (public_read tables),
 * overview = someone must read other people's private rows, which the platform cannot protect yet (ships device-only).
 * unsupported lists the capabilities the platform cannot provide at all: 'push' and 'messaging' (email or SMS to other people).
 */
export function analyzeNeeds(prompt, { extended = false } = {}) {
    const text = clean(prompt);
    const negated = R.negators.test(text);
    // extended (BACKEND_HONESTY_CHECKS=true): also the requests the base terms miss (EXT_* terms and "my data on my other devices", see deviceSyncIntent)
    const accounts = !negated && (R.accounts.test(text) || (extended && R.extAccount.test(text)));
    const extShared = extended && R.extShared.test(text);
    const shared = !negated && (R.shared.test(text) || extShared || (extended && deviceSyncIntent(text)) || (R.customer.test(text) && R.orders.test(text)) || (R.student.test(text) && R.teacher.test(text)));
    const push = R.push.test(text);
    const messaging = R.messaging.test(text);
    const backend = accounts || shared;
    const pairs = (R.customer.test(text) && R.orders.test(text)) || (R.student.test(text) && R.teacher.test(text));
    const peopleShared = shared && (R.shared.test(text.replace(new RegExp(R.sync.source, 'giu'), ' ')) || extShared) || pairs;
    const groupy = R.overview.test(text) || pairs;
    const scope = !backend ? 'none' : (R.public.test(text) || (extended && R.extPublic.test(text))) && !groupy ? 'public' : groupy || peopleShared ? 'overview' : 'personal';
    return { accounts, shared, backend, scope, push, messaging, unsupported: [...(push ? ['push'] : []), ...(messaging ? ['messaging'] : [])], lang: detectLang(text) };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Language of the request (for the notice only). Script first, then stop words for the Latin-script languages.
// ---------------------------------------------------------------------------------------------------------------------------
// Stop words per Latin-script language. `app` is left out of the Spanish and Portuguese lists on purpose: it is the word of every
// language ("todo app"), and counting it for them made English prompts Spanish. it, nl, vi, sw and hinglish have no notice: they are
// here only so that their text is not mistaken for a language that has one (Italian looks like Spanish and French, Dutch like German).
const stop = (words, extra = '') => new RegExp(`(?<![\\p{L}])(${words})(?![\\p{L}])${extra}`, 'giu');
const STOP = {
    es: stop('el|la|los|las|una|un|de|del|al|que|para|con|por|y|todos|gastos|quiero|mi|mis|es|como|más|pero|también|puede|pueden|cada|sin|sus|usuarios|donde'),
    pt: stop('o|os|as|uma|um|de|do|da|dos|das|em|no|na|nos|nas|que|para|com|por|e|todos|não|você|seu|sua|também|mais|pode|podem|meu|minha|onde'),
    fr: stop('le|la|les|une|un|des|de|du|que|pour|avec|et|tous|est|mon|application|dans|sur|pas|vous|nous|qui|où|tout|toute|plus|ligne|je|mes|ses|peut|peuvent|en'),
    de: stop('der|die|das|ein|eine|und|mit|für|nicht|ich|ist|alle|zu|von|auch|aber|oder|wie|auf|im|dem|den|mein|meine|kann|können|sich|wir|nur|wo'),
    id: stop('yang|dan|untuk|dengan|di|ini|aplikasi|saya|semua|dari|bisa|pengguna|buat|membuat|sederhana|penghitung|catatan|daftar|tugas|pelacak|keuangan|belanja|akun|pelanggan|toko'),
    tr: stop('ve|bir|için|ile|bu|her|uygulama|olan|kullanıcı', '|[ğış]'),
    en: stop('the|and|a|an|to|of|for|with|that|app|where|can|all|is|my'),
    it: stop('il|lo|gli|le|della|delle|dei|del|al|che|per|non|sono|è|con|una|un|di|da|in|nel|alla|voglio|vorrei|miei|mie|spese|amici|casa|ogni|tutti|chi|può|possono|dove|anche|ma'),
    nl: stop('de|het|een|en|van|voor|niet|ik|met|mijn|ook|maar|wil|alle|taken|inloggen|bijhouden'),
    vi: stop('và|của|là|cho|một|các|có|không|tôi|muốn|ứng|dụng|để|với|những'),
    sw: stop('na|ya|wa|kwa|ni|la|za|katika|programu|yangu|kila|watu|nataka|kuingia'),
    hinglish: stop('mujhe|ek|chahiye|banao|banana|aur|ke|ki|ka|liye|hai|mera|meri|kar|sake|sakte|jisme|wala|apna|apne|nahi|bhi|se|ko|mein|hoga'),
};
export const LANGS = ['en', 'es', 'pt', 'fr', 'de', 'ar', 'fa', 'hi', 'ru', 'tr', 'id', 'zh', 'ja', 'ko'];

/**
 * The language of the notice: one of LANGS, English whenever the text is not clearly one of them. A wrong-language notice is worse
 * than an English one, so an unknown language (Italian, Dutch, Thai, Hebrew, Urdu, ...), romanised Hindi, or a thin margin between two
 * candidates all give 'en'.
 */
export function detectLang(prompt) {
    const t = clean(prompt);
    const count = (re) => (t.match(re) || []).length;
    if (count(/[぀-ヿ]/g) > 1) return 'ja';
    if (count(/[가-힯]/g) > 1) return 'ko';
    if (count(/[一-鿿]/g) > 1) return 'zh';
    if (count(/[ऀ-ॿ]/g) > 1) return 'hi'; // Marathi and Nepali share the script; the Hindi notice is the nearest
    if (count(/[Ѐ-ӿ]/g) > 1) return count(/[іїєґІЇЄҐ]/g) > 0 ? 'en' : 'ru'; // Ukrainian has no notice
    if (count(/[؀-ۿ]/g) > 1) return count(/[ٹڈڑںےہھۃ]/g) > 0 ? 'en' : count(/[پچژگکی]/g) > 0 ? 'fa' : 'ar'; // Urdu has no notice
    const scored = Object.entries(STOP).map(([lang, re]) => [lang, count(re) * (lang === 'en' ? 0.8 : 1)]).sort((x, y) => y[1] - x[1]);
    const [best, bestN] = scored[0]; const secondN = scored[1][1];
    if (!LANGS.includes(best) || bestN < 2 || bestN - secondN < 1) return 'en';
    return best;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Visible notice. Written by hand, machine quality: needs native review (same status as the app's other translations).
// ---------------------------------------------------------------------------------------------------------------------------
export const NOTICE = {
    en: { ownonly: 'You only see your own entries. Other people\'s entries are not shown in this version.', public: 'Everything posted here is visible to everyone who opens this app. Do not share private details.', device: 'Data stays on this phone. Sign-in and sharing between people are not available in this version.', push: 'Push notifications are not available. Reminders only show while the app is open.', messaging: 'Sending emails or messages to other people is not available. Nothing is sent from this app.' },
    es: { ownonly: 'Solo ves tus propias entradas. Las de otras personas no se muestran en esta versión.', public: 'Todo lo que se publica aquí lo ve cualquier persona que abra esta app. No compartas datos privados.', device: 'Los datos se quedan en este teléfono. Iniciar sesión y compartir con otras personas no está disponible en esta versión.', push: 'Las notificaciones push no están disponibles. Los recordatorios solo se muestran con la app abierta.', messaging: 'Enviar correos o mensajes a otras personas no está disponible. Esta app no envía nada.' },
    pt: { ownonly: 'Você só vê as suas próprias entradas. As de outras pessoas não aparecem nesta versão.', public: 'Tudo o que for publicado aqui fica visível para qualquer pessoa que abrir este app. Não compartilhe dados privados.', device: 'Os dados ficam neste celular. Login e compartilhamento entre pessoas não estão disponíveis nesta versão.', push: 'Notificações push não estão disponíveis. Os lembretes só aparecem com o app aberto.', messaging: 'Enviar e-mails ou mensagens para outras pessoas não está disponível. Este app não envia nada.' },
    fr: { ownonly: 'Vous ne voyez que vos propres entrées. Celles des autres personnes ne sont pas affichées dans cette version.', public: 'Tout ce qui est publié ici est visible par toute personne qui ouvre cette application. Ne partagez pas d\'informations privées.', device: "Les données restent sur ce téléphone. La connexion et le partage entre personnes ne sont pas disponibles dans cette version.", push: "Les notifications push ne sont pas disponibles. Les rappels ne s'affichent que lorsque l'application est ouverte.", messaging: "L'envoi d'e-mails ou de messages à d'autres personnes n'est pas disponible. Cette application n'envoie rien." },
    de: { ownonly: 'Du siehst nur deine eigenen Einträge. Einträge anderer Personen werden in dieser Version nicht angezeigt.', public: 'Alles, was hier veröffentlicht wird, ist für jeden sichtbar, der diese App öffnet. Teile keine privaten Daten.', device: 'Die Daten bleiben auf diesem Telefon. Anmeldung und Teilen mit anderen Personen sind in dieser Version nicht verfügbar.', push: 'Push-Benachrichtigungen sind nicht verfügbar. Erinnerungen erscheinen nur, solange die App geöffnet ist.', messaging: 'Das Senden von E-Mails oder Nachrichten an andere Personen ist nicht verfügbar. Diese App sendet nichts.' },
    ar: { ownonly: 'ترى إدخالاتك أنت فقط. لا تظهر إدخالات الآخرين في هذه النسخة.', public: 'كل ما يُنشر هنا يراه أي شخص يفتح هذا التطبيق. لا تشارك بيانات خاصة.', device: 'تبقى البيانات على هذا الهاتف. تسجيل الدخول والمشاركة بين الأشخاص غير متاحين في هذه النسخة.', push: 'الإشعارات الفورية غير متاحة. تظهر التذكيرات فقط أثناء فتح التطبيق.', messaging: 'إرسال رسائل بريد أو رسائل إلى أشخاص آخرين غير متاح. لا يرسل هذا التطبيق أي شيء.' },
    fa: { ownonly: 'فقط ورودی‌های خودتان را می‌بینید. ورودی‌های دیگران در این نسخه نمایش داده نمی‌شود.', public: 'هر چیزی که اینجا منتشر شود برای هر کسی که این برنامه را باز کند قابل مشاهده است. اطلاعات خصوصی را به اشتراک نگذارید.', device: 'داده‌ها روی همین تلفن می‌مانند. ورود به حساب و اشتراک‌گذاری بین افراد در این نسخه در دسترس نیست.', push: 'اعلان‌های فوری در دسترس نیست. یادآورها فقط وقتی برنامه باز است نمایش داده می‌شوند.', messaging: 'ارسال ایمیل یا پیام به دیگران در دسترس نیست. این برنامه چیزی ارسال نمی‌کند.' },
    hi: { ownonly: 'आप सिर्फ़ अपनी एंट्रियाँ देखते हैं। इस संस्करण में दूसरों की एंट्रियाँ नहीं दिखाई जातीं।', public: 'यहाँ पोस्ट की गई हर चीज़ इस ऐप को खोलने वाले हर व्यक्ति को दिखती है। निजी जानकारी साझा न करें।', device: 'डेटा इसी फ़ोन पर रहता है। इस संस्करण में साइन-इन और लोगों के बीच साझा करना उपलब्ध नहीं है।', push: 'पुश नोटिफ़िकेशन उपलब्ध नहीं हैं। रिमाइंडर सिर्फ़ ऐप खुला होने पर दिखते हैं।', messaging: 'दूसरे लोगों को ईमेल या संदेश भेजना उपलब्ध नहीं है। यह ऐप कुछ भी नहीं भेजता।' },
    ru: { ownonly: 'Вы видите только свои записи. Записи других людей в этой версии не показываются.', public: 'Всё, что публикуется здесь, видит любой, кто откроет это приложение. Не делитесь личными данными.', device: 'Данные остаются на этом телефоне. Вход в аккаунт и обмен данными между людьми в этой версии недоступны.', push: 'Push-уведомления недоступны. Напоминания показываются только при открытом приложении.', messaging: 'Отправка писем и сообщений другим людям недоступна. Это приложение ничего не отправляет.' },
    tr: { ownonly: 'Yalnızca kendi kayıtlarınızı görürsünüz. Başkalarının kayıtları bu sürümde gösterilmez.', public: 'Burada paylaşılan her şeyi bu uygulamayı açan herkes görebilir. Özel bilgilerinizi paylaşmayın.', device: 'Veriler bu telefonda kalır. Bu sürümde oturum açma ve kişiler arasında paylaşım yoktur.', push: 'Anlık bildirimler kullanılamaz. Hatırlatmalar yalnızca uygulama açıkken gösterilir.', messaging: 'Başka kişilere e-posta veya mesaj göndermek kullanılamaz. Bu uygulama hiçbir şey göndermez.' },
    id: { ownonly: 'Anda hanya melihat catatan Anda sendiri. Catatan orang lain tidak ditampilkan di versi ini.', public: 'Semua yang diposting di sini terlihat oleh siapa saja yang membuka aplikasi ini. Jangan bagikan data pribadi.', device: 'Data tetap di ponsel ini. Masuk akun dan berbagi antar orang tidak tersedia di versi ini.', push: 'Notifikasi push tidak tersedia. Pengingat hanya muncul saat aplikasi terbuka.', messaging: 'Mengirim email atau pesan ke orang lain tidak tersedia. Aplikasi ini tidak mengirim apa pun.' },
    zh: { ownonly: '你只能看到自己的记录。此版本不显示其他人的记录。', public: '在此发布的所有内容，任何打开此应用的人都能看到。请勿分享私人信息。', device: '数据只保存在这部手机上。此版本不支持登录和与他人共享。', push: '不支持推送通知。提醒仅在应用打开时显示。', messaging: '无法向其他人发送邮件或消息。此应用不会发送任何内容。' },
    ja: { ownonly: '表示されるのは自分の記録だけです。このバージョンでは他の人の記録は表示されません。', public: 'ここに投稿した内容は、このアプリを開いた誰にでも見えます。個人情報は共有しないでください。', device: 'データはこの端末にだけ保存されます。このバージョンではログインと他の人との共有は使えません。', push: 'プッシュ通知は使えません。リマインダーはアプリを開いている間だけ表示されます。', messaging: '他の人へのメールやメッセージの送信は使えません。このアプリは何も送信しません。' },
    ko: { ownonly: '본인의 기록만 볼 수 있습니다. 이 버전에서는 다른 사람의 기록이 표시되지 않습니다.', public: '여기에 게시한 모든 내용은 이 앱을 여는 누구에게나 보입니다. 개인 정보를 공유하지 마세요.', device: '데이터는 이 휴대폰에만 저장됩니다. 이 버전에서는 로그인과 다른 사람과의 공유를 사용할 수 없습니다.', push: '푸시 알림은 사용할 수 없습니다. 알림은 앱이 열려 있을 때만 표시됩니다.', messaging: '다른 사람에게 이메일이나 메시지를 보낼 수 없습니다. 이 앱은 아무것도 보내지 않습니다.' },
};
const RTL = new Set(['ar', 'fa']);
export const NOTICE_MARK = 'data-vb-note';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The notice element for the given kinds ('device', 'push', 'messaging') in `lang` (English when unknown). */
export function noticeHtml(kinds, lang) {
    const L = NOTICE[lang] || NOTICE.en;
    const lines = [...new Set(kinds)].filter((k) => L[k]).map((k) => `<div>${esc(L[k])}</div>`).join('');
    const dir = RTL.has(lang) ? 'rtl' : 'ltr';
    return `<div ${NOTICE_MARK}="local" role="note" dir="${dir}" lang="${NOTICE[lang] ? lang : 'en'}" style="box-sizing:border-box;margin:0;padding:8px 36px 8px 12px;background:#fff8e1;color:#5d4a00;border-bottom:1px solid #f0d98a;font:13px/1.4 system-ui,sans-serif;position:relative">${lines}<button type="button" aria-label="OK" onclick="this.parentNode.style.display='none'" style="position:absolute;top:4px;${RTL.has(lang) ? 'left' : 'right'}:6px;border:0;background:transparent;color:inherit;font-size:18px;line-height:1;padding:4px 8px">&times;</button></div>`;
}

/** Puts the notice right after the opening <body> tag of index.html. A page that already has one is left alone. */
export function injectNotice(files, kinds, lang) {
    const idx = files['index.html'];
    if (!kinds.length || typeof idx !== 'string' || idx.includes(NOTICE_MARK)) return files;
    const html = noticeHtml(kinds, lang);
    const body = /<body\b[^>]*>/i.exec(idx);
    const next = body ? idx.slice(0, body.index + body[0].length) + html + idx.slice(body.index + body[0].length) : html + idx;
    return { ...files, 'index.html': next };
}

// ---------------------------------------------------------------------------------------------------------------------------
// What the generated files actually do.
// ---------------------------------------------------------------------------------------------------------------------------
const TEXT_FILE = /\.(html?|js|mjs)$/i;
const sdkUses = (files, re) => Object.entries(files).some(([p, c]) => TEXT_FILE.test(p) && p.split('/').pop() !== 'vibe.js' && typeof c === 'string' && re.test(c));

/** True when the app signs people in and keeps its data through the platform: vibe.auth, vibe.db and a schema file. */
export function usesPlatformBackend(files) {
    return sdkUses(files, /\bvibe\.auth\b/) && sdkUses(files, /\bvibe\.db\b/) && Object.keys(files).some((p) => p.split('/').pop() === 'vibe.schema.json');
}

// Any use of the platform SDK (vibe.auth, vibe.db, vibe.ai, vibe.api, vibe.storage, ...) outside vibe.js itself. `<script src="vibe.js">` is not a use.
const VIBE_USE = /\bvibe\.(?!js\b)[A-Za-z_$]|\bvibe\[|\bwindow(?:\.vibe\b|\[\s*['"`]vibe)/;

// The code of a file with comments and string literals removed (template literals keep only their ${...} parts), so the word "vibe" in
// prose or in a text string is not mistaken for the SDK. For a page, only the inline scripts and inline event handlers count.
function codeOf(path, text) {
    let code = text;
    if (/\.html?$/i.test(path)) {
        const parts = [];
        for (const m of text.matchAll(/<script\b[^>]*>([^]*?)<\/script>/gi)) parts.push(m[1]);
        for (const m of text.matchAll(/\son[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) parts.push(m[1] ?? m[2]);
        code = parts.join('\n');
    }
    return code
        .replace(/\/\*[^]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
        .replace(/`(?:\\.|[^`\\])*`/g, (t) => [...t.matchAll(/\$\{([^}]*)\}/g)].map((m) => ` ${m[1]} `).join(' '))
        .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""');
}
// The ways a script reaches the SDK without writing vibe.<module> in one piece: an alias (var v = vibe; const { ai } = vibe), optional
// chaining or a line break before the dot, a space before the dot, bracket access on the global object.
const ROOT = '(?:(?:window|globalThis|self|top|parent|this)\\s*\\.\\s*)?';
const VIBE_ALIAS = new RegExp(`=\\s*${ROOT}vibe\\s*(?:[;,)}]|$)|\\bvibe\\s*\\?\\.|\\bvibe\\s+\\.|\\bvibe\\s*\\n\\s*\\.|\\bwindow\\s*\\.\\s*vibe\\b`, 'm');
// A string built from pieces ("vi" + "be") inside a bracket access is the one case that survives string stripping: look at the raw text.
const VIBE_BUILT = /\b(?:window|globalThis|self|top|parent|this)\s*\[\s*(?:['"`]vibe['"`]|['"`]v['"`]\s*\+\s*['"`]ibe|['"`]vi['"`]\s*\+\s*['"`]be|['"`]vib['"`]\s*\+\s*['"`]e)/;

/**
 * True when a page or script uses the platform SDK in any way a text check can see: vibe.<module>, an alias of vibe, vibe?.x,
 * destructuring, a line break or space before the dot, bracket access on window/self/globalThis/this with the name or with a built
 * string. NOT caught: a name assembled from character codes, reversed or joined strings, eval, a value read from storage, or vibe
 * passed as an argument. Those need the SDK file to be present, and it is only added when the plain form appears, so an app that
 * hides its use from this check has no SDK and fails its browser check instead of shipping a false notice.
 */
export function usesAnyVibe(files) {
    if (sdkUses(files, VIBE_USE) || sdkUses(files, VIBE_BUILT)) return true;
    return Object.entries(files).some(([p, c]) => TEXT_FILE.test(p) && p.split('/').pop() !== 'vibe.js' && typeof c === 'string' && VIBE_ALIAS.test(codeOf(p, c)));
}

// ---------------------------------------------------------------------------------------------------------------------------
// Rules added to the generation prompt.
// ---------------------------------------------------------------------------------------------------------------------------
// A complete, small app written the way the platform expects (checked by the tests with the real static checks and, where
// Chrome is installed, the real browser check against the in-memory SDK stand-in). The model copies the structure, not the words.
export const REFERENCE_SCHEMA = '{"version":1,"tables":{"posts":{"access":"public_read","columns":{"author":{"type":"text","required":true},"text":{"type":"text","required":true}},"indexes":[["author"]]}}}';
export const REFERENCE_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Community board</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px}.hide{display:none}li{padding:6px 0;border-bottom:1px solid #ddd}</style>
<script src="vibe.js"></script></head>
<body>
<h1>Community board</h1>
<p>Everything posted here is visible to everyone.</p>
<section id="signin" class="hide"><input id="email" type="email" placeholder="you@example.com"><button id="send" type="button">Send sign-in link</button><p id="signinMsg"></p></section>
<section id="compose" class="hide"><p><span id="who"></span> <button id="signout" type="button">Sign out</button></p>
<input id="name" placeholder="Display name (shown with your posts)" maxlength="40"><input id="entry" placeholder="Write something"><button id="add" type="button">Post</button></section>
<p><button id="refresh" type="button">Refresh</button></p>
<p id="status"></p><ul id="list"></ul>
<script>
var $ = function (id) { return document.getElementById(id); };
function show(user) {
  $('signin').className = user ? 'hide' : '';
  $('compose').className = user ? '' : 'hide';
  if (user) $('who').textContent = user.email;
}
function fail(e, el) {
  if (e && e.status === 401) { show(null); return; }
  el.textContent = e && e.status === 429 ? 'Too many requests, try again in a moment.' : e && e.status === 0 ? 'You are offline.' : 'Something went wrong, try again.';
}
function load() {
  $('status').textContent = 'Loading...';
  vibe.db.from('posts').select({ order: [{ col: 'created_at', dir: 'desc' }], limit: 50 }).then(function (r) {
    $('status').textContent = r.rows.length ? '' : 'Nothing here yet';
    $('list').innerHTML = '';
    r.rows.forEach(function (row) { var li = document.createElement('li'); li.textContent = row.author + ': ' + row.text; $('list').appendChild(li); });
  }).catch(function (e) { fail(e, $('status')); });
}
$('send').onclick = function () {
  vibe.auth.signIn($('email').value).then(function () { $('signinMsg').textContent = 'Check your email for the link'; })
    .catch(function (e) { fail(e, $('signinMsg')); });
};
$('signout').onclick = function () { vibe.auth.signOut().catch(function () {}); };
$('add').onclick = function () {
  var text = $('entry').value.trim(); var name = $('name').value.trim();
  if (!text) return;
  if (!name) { $('status').textContent = 'Type a display name first'; return; }
  vibe.db.from('posts').insert({ author: name, text: text }).then(function () { $('entry').value = ''; load(); }).catch(function (e) { fail(e, $('status')); });
};
$('refresh').onclick = load;
vibe.auth.onChange(show);
load();
vibe.auth.ready.then(function () { return vibe.auth.user(); }).then(show).catch(function () { show(null); });
</script></body></html>`;

/**
 * The mandatory backend block: the app must be built on vibe.auth and vibe.db. `scope` is 'personal' (each person's own data,
 * "owner" tables) or 'public' (posts for the whole world, "public_read" tables). The platform enforces both on the server
 * (platform/data/query.js authorize(): every statement on an owner table, and every write on a public_read table, is limited to
 * rows whose user_id is the caller). It has no admin role and no group, so a table readable by every signed-in person
 * ("authenticated") would hand each customer's or student's rows to every other person who signs in with any email: never use it.
 */
export function backendRequiredRules(needs) {
    const scope = needs.scope === 'public' ? 'public' : 'personal';
    const what = scope === 'public' ? 'posts everyone can read' : needs.accounts ? 'accounts (sign-in) with the person\'s own saved data' : 'the person\'s own data kept on a server';
    const access = scope === 'public'
        ? `- Access: posts, comments and guestbook messages that are meant for everyone use "public_read" (anyone, signed in or not, reads all rows; only a row's author changes or deletes it). Any table holding something private (settings, drafts, saved items) uses "owner" (only its author sees it). NEVER use "authenticated": every signed-in person, which means anyone with an email address, could read every row. NEVER put a phone number, email address, street address, card or ID number, or a real full name in a "public_read" table: store only a display name the person typed into a field for the post (never the part of their email before the @, which is usually their real name), and tell them in the app that posts are public.`
        : `- Access: EVERY table uses "owner": the platform lets each signed-in person read and change only their own rows, and nobody can read anyone else's. NEVER use "authenticated" or "public_read" for this app: there is no admin role, so a table readable by everyone signed in would show each person's data to every other person who signs in with any email address. If the request also wants one person (a shop owner, a teacher, a group) to read other people's entries, that cannot be done here: do not fake it, and do not build an "all orders" or "all students" screen; each person sees only their own entries.`;
    return `
## THIS REQUEST NEEDS THE PLATFORM BACKEND (mandatory, overrides "WHEN NOT TO" above)
The request asks for ${what}. localStorage cannot do that: it keeps data on one phone only. Build this app on vibe.auth and vibe.db. The platform and its limits are real: no server code to write, no keys.
- index.html loads <script src="vibe.js"></script>. Write vibe.schema.json with a table for every kind of record the app keeps (orders, bookings, notes, scores, posts). Table names, column names and their types must be exactly what the code uses.
${access}
- Start: await vibe.auth.ready, then vibe.auth.user(); signed out shows the sign-in screen (email, "Send sign-in link", the "Check your email" message), signed in shows the app with the email and a Sign out button.${scope === 'public' ? ' The list of public posts is shown to signed-out visitors too; only posting needs sign-in.' : ' Do not show another person\'s data under any condition.'}
- Every record the request calls shared or per-person goes through vibe.db (insert, select, update, delete). localStorage is only for UI preferences. Never store passwords in rows.
- Refresh lists after the person's own writes, on a visible Refresh button and when the tab becomes visible. No polling timers: the platform caps requests per app and day.
- Catch every call, show friendly states (loading, "Nothing here yet", offline, 401 back to sign-in, 429 slow down).
- Write every visible word in the language of the request.
Reference app that passes the platform checks (a public board; copy its structure and calls; change the tables, the access level as required above, the fields, the screens and the language to fit the request, and build the full app the request describes, not this sample):
<file path="index.html">
${REFERENCE_HTML}
</file>
<file path="vibe.schema.json">
${REFERENCE_SCHEMA}
</file>`;
}

/** Device-only rules: used when the request needs the backend but the platform is off. */
export const DEVICE_ONLY_RULES = `
## THIS REQUEST NEEDS ACCOUNTS OR DATA SHARED WITH OTHER PEOPLE, WHICH CANNOT BE PROVIDED SAFELY HERE
Build the closest useful app for ONE person on THIS phone, with all data in localStorage. Do not build a sign-in screen, do not fake accounts, do not imply that anything is shared with, synced to or visible to other people, and do not use any vibe call. The platform puts a notice at the top of the page saying that the data stays on this phone: do not add a notice of your own about it.`;

/** Added whenever the request asks for something the platform cannot do. */
export function unsupportedRules(needs) {
    const lines = [];
    if (needs.push) lines.push('push notifications (reminders can only show while the app is open: use in-page alerts and a visible due list)');
    if (needs.messaging) lines.push('sending email, SMS or messages to other people (offer a link that opens the person\'s own mail or messages app with the text filled in, and never say anything was sent)');
    if (!lines.length) return '';
    return `
## NOT AVAILABLE: ${needs.unsupported.join(', ')}
This platform cannot provide: ${lines.join('; ')}. Build the closest in-app version and never claim the missing feature works. The platform puts a notice at the top of the page saying so in the person's language: do not add a notice of your own about it.`;
}

const PRIVATE_COLUMN = /phone|tel(?:ephone)?\b|mobile|whatsapp|e[-_]?mail|address|street|zip|postal|(?<![a-z])card(?![a-z])|card_?num|iban|user_?id|owner_?id|uid\b|account_?no|passport|ssn|dob|birth|password|token|secret|national_?id/i;

const schemaEntry = (files) => Object.entries(files).find(([p]) => p.split('/').pop() === 'vibe.schema.json');
const tablesOf = (raw) => { try { const t = JSON.parse(raw)?.tables; return t && typeof t === 'object' ? t : {}; } catch { return {}; } };

const RANK = { private: 0, owner: 1, public_read: 2, authenticated: 3 };
const hasPrivateColumn = (def, was, same) => Object.keys(def.columns || {}).some((c) => PRIVATE_COLUMN.test(c) && !(same && was?.columns && c in was.columns));

/**
 * Why a table cannot ship as written, or null. `scope` is the request's scope (new apps): every scope except 'public' must keep
 * EVERY table "owner" (nobody else can read the rows); a public request may use "public_read" but never "authenticated" and never
 * with private-looking columns. `baseline` is the project's existing tables (edits): a table that already had the same access there
 * is not blamed for it (existing apps keep working; only what the edit adds or changes is held to the rules). An edit may not WIDEN
 * a table (owner to public_read or authenticated: every private row becomes readable by others), may not add a public table to an
 * app that has none, and may not add a private-looking column to a public table.
 */
function tableIssue(name, def, { scope, baseline }) {
    if (!def || typeof def !== 'object') return null;
    const was = baseline?.[name];
    const same = !!was && was.access === def.access;
    if (def.access === 'authenticated') return same ? null : was && RANK[was.access] < RANK.authenticated ? 'widened' : 'authenticated';
    if (def.access === 'public_read' && hasPrivateColumn(def, was, same)) return 'private_columns';
    if (baseline && def.access === 'public_read' && !same) {
        if (was && RANK[was.access] < RANK.public_read) return 'widened';
        if (!was && !Object.values(baseline).some((d) => d?.access === 'public_read')) return 'widened'; // a new public table in an app that has none
    }
    if (scope && scope !== 'public' && def.access !== 'owner') return 'not_owner';
    return null;
}

/** The access a table with an issue ships with: the previous access of a widened table, a plain public_read for an "authenticated" table in a public request (community comments keep working; never when it has private-looking columns, user_id or email included), otherwise owner. */
function safeAccess(name, def, issue, { scope, baseline }) {
    const was = baseline?.[name];
    if (was && RANK[was.access] < RANK[def.access] && was.access !== 'authenticated') return was.access;
    if (issue === 'authenticated' && scope === 'public' && !hasPrivateColumn(def, null, false)) return 'public_read'; // a community board's comments stay readable by the community, not just by their author
    return 'owner';
}

/** Tables the platform cannot keep private for this request. Empty when the schema is absent or unreadable (the normal checks report that). */
export function schemaLeakProblems(files, { scope, baseline } = {}) {
    const entry = schemaEntry(files);
    if (!entry) return [];
    const out = [];
    for (const [name, def] of Object.entries(tablesOf(entry[1]))) {
        const issue = tableIssue(name, def, { scope, baseline });
        if (issue === 'widened') out.push(`table "${name}" would become readable by other people (access "${def.access}"${baseline?.[name] ? `, it was "${baseline[name].access}"` : ', a new public table in an app that has none'}): this change would expose rows the app keeps private. Keep the access "${baseline?.[name]?.access || 'owner'}"`);
        else if (issue === 'authenticated') out.push(`table "${name}" uses access "authenticated": every signed-in person, which means anyone with an email address, can read ALL its rows. Use "owner" (each person sees only their own rows) or, for posts meant for the whole world, "public_read"`);
        else if (issue === 'private_columns') out.push(`public table "${name}" has private-looking columns (${Object.keys(def.columns).filter((c) => PRIVATE_COLUMN.test(c)).slice(0, 3).join(', ')}): anyone, even signed out, can read every row of a "public_read" table. Remove them or make the table "owner"`);
        else if (issue === 'not_owner') out.push(`table "${name}" uses access "${def.access}", but this app is for each person's own data: every table must use "owner" (nobody can read anyone else's rows)`);
    }
    return out;
}

/** The same tables made safe (see safeAccess: normally "owner"). Returns { files, changed }. */
export function sanitizeSchema(files, { scope, baseline } = {}) {
    const entry = schemaEntry(files);
    if (!entry) return { files, changed: false, owner: false };
    let spec;
    try { spec = JSON.parse(entry[1]); } catch { return { files, changed: false, owner: false }; }
    let changed = false; let owner = false;
    for (const [name, def] of Object.entries(spec?.tables || {})) {
        const issue = tableIssue(name, def, { scope, baseline });
        if (issue) { def.access = safeAccess(name, def, issue, { scope, baseline }); changed = true; if (def.access === 'owner') owner = true; }
    }
    return changed ? { files: { ...files, [entry[0]]: JSON.stringify(spec) }, changed, owner } : { files, changed, owner };
}

/** The app ships under "Data stays on this phone", so it must not call the platform at all (accounts, tables, files, AI and API calls all send data off the phone). */
export const DEVICE_CALLS_PROBLEM = 'the app will be labelled "Data stays on this phone", but it calls the vibe SDK (vibe.auth, vibe.db, vibe.storage, vibe.ai, vibe.api or similar). Remove every vibe call and the vibe.js script tag; keep all data in localStorage and do not fake sign-in or sharing';

export const BACKEND_MISSING_PROBLEM = 'the request asks for accounts or data shared between people, but the app keeps everything in localStorage. Rewrite it on the platform backend: load <script src="vibe.js"></script>, write vibe.schema.json, require vibe.auth sign-in (email magic link) and keep the shared or per-person records with vibe.db, exactly as the "THIS REQUEST NEEDS THE PLATFORM BACKEND" section shows';

/**
 * One build's capability plan and its three hooks: rules (added to the system prompt), llm (wraps the model client so the gate
 * knows which pass a draft belongs to) and check/finish. `mode` is what the finished app will be:
 *   platform    the request needs the backend and the app uses it
 *   device_only the request needs the backend but the app ships on this phone only (notice added)
 *   none        the request does not need the backend
 */
export function createCapabilityPlan(prompt, { vibeOn, kind = 'generate', existing = null, honesty = false }) {
    // honesty: false/'off', 'report' (findings are recorded, nothing else changes) or true/'act' (a pretend backend in a request that asked for one gets a fix pass and a label)
    const hmode = honesty === 'report' ? 'report' : honesty ? 'act' : 'off';
    // Edits (customize, tweak) add no rules and never need a notice about the request, but they get the same leak guard, held to
    // what the edit adds or changes: tables the project already has are left alone so existing apps keep working.
    const edit = kind !== 'generate';
    const editLang = (() => { const m = /<html\b[^>]*\blang=["']?([a-z]{2})/i.exec(String(existing?.['index.html'] ?? '')); return m && LANGS.includes(m[1].toLowerCase()) ? m[1].toLowerCase() : detectLang(prompt); })();
    const needs = edit ? { accounts: false, shared: false, backend: false, scope: 'none', push: false, messaging: false, unsupported: [], lang: editLang } : analyzeNeeds(prompt, { extended: hmode === 'act' });
    const old = edit ? schemaEntry(existing || {}) : null;
    const guard = edit ? { baseline: old ? tablesOf(old[1]) : {} } : { scope: needs.scope };
    const requireBackend = needs.backend && vibeOn && needs.scope !== 'overview';
    const platform = vibeOn && needs.scope !== 'overview'; // the app may use vibe.auth / vibe.db at all (honesty findings: what can be acted on depends on it)
    // What the finished app pretends to be (never for edits). Only a request that asked for accounts or shared data acts on it; otherwise it is recorded.
    const seen = (files) => (hmode !== 'off' && !edit ? backendFindings(files, { enabled: true }) : []);
    const acting = (found) => (hmode === 'act' && needs.backend ? actionable(found, { platform }) : []);
    const calls = new Map();
    let lastModel = null;
    const state = { degraded: false, needs };

    return {
        needs, state, requireBackend,
        rules() {
            const backendBlock = !needs.backend ? '' : requireBackend ? backendRequiredRules(needs) : DEVICE_ONLY_RULES;
            return backendBlock + unsupportedRules(needs);
        },
        /** Wraps the model client: counts calls per model, so the first draft and its fix pass can be told apart. */
        llm(inner) {
            return { isOpen: (m) => inner.isOpen?.(m), chat: async (args) => { lastModel = args.model; calls.set(args.model, (calls.get(args.model) || 0) + 1); return inner.chat(args); } };
        },
        /**
         * Wraps the normal check. A draft that leaks (an "authenticated" table, private columns in a public one) or that ignores the
         * backend gets ONE fix pass; a draft that still ignores the backend then ships as a device-only app instead of failing the build.
         * Every table must be "owner" unless the request is a public board; anything else is never shipped as written: after the fix pass finish()
         * rewrites it to "owner" and the app says so.
         */
        async check(files, base) {
            const leaks = vibeOn ? schemaLeakProblems(files, guard) : [];
            const missing = requireBackend && !usesPlatformBackend(files);
            const strayVibe = needs.backend && !usesPlatformBackend(files) && usesAnyVibe(files); // would ship under the device-only notice, which would then be untrue
            // BACKEND_HONESTY_CHECKS: what the draft pretends to be (fake sign-in, records only in this browser, a hard-coded list standing in for a database)
            const pretend = acting(seen(files));
            if (!leaks.length && !missing && !strayVibe && !pretend.length) return base;
            if ((calls.get(lastModel) || 0) > 1) {
                state.degraded = true;
                // A notice that says the data stays on the phone is only allowed on an app that really never calls the platform: no ship, next model.
                return strayVibe ? { ok: false, hasApp: true, problems: [...(base.problems || []), DEVICE_CALLS_PROBLEM] } : base;
            } // second draft: ship it device-only or, for a leaking table, with the table made private (finish)
            const problems = [...(base.problems || []), ...leaks, ...(missing ? [BACKEND_MISSING_PROBLEM] : []), ...(strayVibe ? [DEVICE_CALLS_PROBLEM] : []), ...findingProblems(pretend, { platform })];
            // soft: only "the app does not use the backend it was asked to" (a missing backend, a pretend one) is wrong with this draft. The draft works, so if the
            // fix pass does not give back a better one, generateApp ships this one (it is labelled by finish). A leak, a stray vibe call or any other problem is hard.
            const soft = base.ok !== false && !leaks.length && !strayVibe && (missing || pretend.length > 0);
            return { ok: false, hasApp: true, ...(soft ? { soft: true } : {}), problems };
        },
        /** Final files and what to record: adds the notice for whatever the finished app does not do. */
        finish(input) {
            const fixed = vibeOn ? sanitizeSchema(input, guard) : { files: input, changed: false, owner: false };
            const files = fixed.files;
            const backend = usesPlatformBackend(files);
            const publicTable = !edit && backend && Object.entries(files).some(([p, c]) => p.split('/').pop() === 'vibe.schema.json' && /"access"\s*:\s*"public_read"/.test(String(c)));
            const found = seen(files);
            const usesAny = usesAnyVibe(files); // decided from the FINAL files: an app that really calls the platform is never labelled "stays on this phone"
            const kinds = [...(needs.backend && !backend && !usesAny ? ['device'] : []), ...(fixed.owner || (backend && needs.scope === 'overview') ? ['ownonly'] : []), ...(publicTable ? ['public'] : []), ...needs.unsupported];
            const mode = backend || usesAny ? 'platform' : !needs.backend ? 'none' : 'device_only';
            const out = injectNotice(files, kinds, needs.lang);
            // notes: what the creator is told in the build result (the same words the page shows, in the language of the request); codes plus text, never anything from the app
            const L = NOTICE[needs.lang] || NOTICE.en;
            const notes = [...new Set(kinds)].filter((k) => L[k]).map((code) => ({ code, text: L[code] }));
            return { files: out, notes, record: { mode, scope: needs.scope, needs: [needs.accounts && 'accounts', needs.shared && 'shared', ...needs.unsupported].filter(Boolean), notice: kinds.length ? kinds : undefined, lang: needs.lang, gateFix: state.degraded || undefined, schemaFixed: fixed.changed || undefined, usesPlatform: usesAny, needsBackend: needs.backend, honesty: hmode === 'off' || edit ? undefined : hmode, findings: found.length ? found.map((f) => f.id) : undefined } };
        },
    };
}

/** The plan for one build, or null when none applies (CAPABILITY_PLAN=off, or an edit with the platform off). New apps and edits both get one. */
export function planForBuild({ kind, prompt, vibeOn, existing = null, off = false, honesty = false }) {
    if (off) return null;
    if (kind !== 'generate' && !vibeOn) return null;
    return createCapabilityPlan(prompt, { vibeOn, kind, existing, honesty });
}
