// Does a build or change request ask for accounts, or for data that follows people or is shared between them? Deterministic and free:
// no model call, nothing stored, the words never leave this module (only codes do). Used by lib/backendplan.js.
//
// scope: personal = each person's own data ("owner" tables); public = posts for the whole world ("public_read");
//        overview = someone must read other people's private rows, which the platform cannot protect yet; none = no need.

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

// Things a whole group uses together: everyone must see what the others added (votes and their results, a sign-up sheet, a shared list).
// Used only with the shared-apps option (analyzeNeeds(text, { group: true })); without it such a request keeps its old scope.
const GROUP_TERMS = [
    // en
    'polls?\\b', 'vot(e|es|ing)\\b', 'ballots?', 'rsvps?', 'sign-?up sheet', 'potluck', 'who.s (coming|in|bringing)', 'see (the )?(votes|who voted)', 'everyone (can )?(vote|add|pick|choose|sign up)',
    '(shared|group|team|family|household|house|office|class|club) (shopping )?(list|lists|checklist|board|calendar|schedule|chores?|tasks?|to-?dos?)',
    // es / pt / fr / de / it
    'encuestas?', 'votar', 'votaci(ó|o)n', 'votos?\\b', 'enquetes?', 'vota(ç|c)(ã|a)o', 'sondages?', 'voter\\b', 'scrutin', 'umfragen?', 'abstimm', 'sondaggi', 'votazion',
    // others
    'استطلاع', 'تصويت', 'मतदान', 'वोट', 'опрос', 'голосован', 'anket', 'oylama', 'jajak pendapat', 'pemungutan suara', 'voting\\b', '投票', '问卷', '投票する', '투표', '설문',
];
// The creator asked for people to prove who they are before adding (one vote per person).
const IDENTITY_TERMS = ['votes? (can.t|cannot|can not) be faked', 'one vote (per|each)', 'only (signed[- ]in|logged[- ]in|registered)', 'verified (voters|users|people)'];

// An explicit "no" to the backend wins.
const NEGATORS = [
    '(no|without|zero) (a )?(log ?in|sign|account|database|backend|internet|server|cloud)', 'offline', '(local|device)[- ]only', 'log ?in[- ]?(free|less)', 'sign[- ]?(in|up)[- ]?(free|less)', 'no[- ]?log ?in', 'without (logging|signing) (in|up)', 'account[- ]?(free|less)', 'only (on|in) (my|this|the) (phone|device)',
    'sin (cuenta|login|registro|iniciar|internet|base de datos|nube)', 'sem (login|conta|cadastro|internet|nuvem)', 'sans (compte|connexion|internet)', 'ohne (anmeldung|konto|internet)',
    'بدون (تسجيل|حساب|إنترنت|انترنت)', 'बिना (लॉग|अकाउंट|इंटरनेट)', 'без (регистрации|аккаунта|интернета)', 'tanpa (login|akun|internet)',
];

const R = {
    accounts: word(ACCOUNT_TERMS), shared: word(SHARED_TERMS), customer: word(CUSTOMER), orders: word(ORDERS), student: word(STUDENT), teacher: word(TEACHER),
    sync: word(SYNC_TERMS), extAccount: word(EXT_ACCOUNT_TERMS), extShared: word(EXT_SHARED_TERMS), extPublic: word(EXT_PUBLIC_TERMS), negators: word(NEGATORS), overview: word(OVERVIEW_TERMS), public: word(PUBLIC_TERMS), group: word(GROUP_TERMS), identity: word(IDENTITY_TERMS),
};

const clean = (s) => String(s ?? '').normalize('NFKC').slice(0, 4000);

/**
 * @returns {{ accounts: boolean, shared: boolean, backend: boolean, scope: 'none'|'personal'|'public'|'overview'|'group', pairs: boolean, identity?: 'name'|'signin' }}
 * pairs: people send things to one other person (customers and orders, students and a teacher). backend is false when the request says it
 * must work without accounts or a server. With { group: true } a request a whole group uses together (a poll, votes and results, a shared
 * list) gets scope 'group' and identity 'signin' when it asks for sign-in, else 'name'.
 */
export function analyzeNeeds(prompt, { group = false } = {}) {
    const text = clean(prompt);
    const negated = R.negators.test(text);
    const accounts = !negated && (R.accounts.test(text) || R.extAccount.test(text));
    const extShared = R.extShared.test(text);
    const shared = !negated && (R.shared.test(text) || extShared || deviceSyncIntent(text) || (R.customer.test(text) && R.orders.test(text)) || (R.student.test(text) && R.teacher.test(text)));
    const backend = accounts || shared;
    const pairs = (R.customer.test(text) && R.orders.test(text)) || (R.student.test(text) && R.teacher.test(text));
    const peopleShared = shared && (R.shared.test(text.replace(new RegExp(R.sync.source, 'giu'), ' ')) || extShared) || pairs;
    const groupy = R.overview.test(text) || pairs;
    const scope = !backend ? 'none' : (R.public.test(text) || R.extPublic.test(text)) && !groupy ? 'public' : groupy || peopleShared ? 'overview' : 'personal';
    if (group && !negated && !pairs && R.group.test(text)) {
        return { accounts, shared: true, backend: true, scope: 'group', pairs: false, identity: accounts || R.identity.test(text) ? 'signin' : 'name' };
    }
    return { accounts, shared, backend, scope, pairs: !!pairs && backend };
}
