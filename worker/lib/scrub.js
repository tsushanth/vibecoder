// Redacts credentials that users paste into prompts so they are never forwarded to a model provider
// (and never copied into a generated app). Conservative on purpose: known key formats plus
// "key/secret/token/password: <long value>" patterns.
const KNOWN = [
    /AIza[0-9A-Za-z_\-]{30,}/g,                      // Google API key
    /\bAQ\.[A-Za-z0-9_\-]{30,}/g,                    // Google AI Studio key
    /\bsk-[A-Za-z0-9_\-]{20,}/g,                     // OpenAI, Anthropic (sk-ant-), OpenRouter (sk-or-)
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g,   // GitHub tokens
    /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,               // Slack
    /\bAKIA[0-9A-Z]{16}\b/g,                         // AWS access key id
    /\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}/g, // JWT
    /\bsb_(?:secret|publishable)_[A-Za-z0-9_\-]{20,}/g, // Supabase
    /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{20,}/g,   // Stripe
];
// "api key - XXXX", "token: XXXX", "password=XXXX" followed by a long opaque value: redact the value only.
// Labels come in the languages VibeBuild is used in (2026-11-28 pilot: contraseña, şifre, senha, कूटशब्द, كلمة المرور, kata sandi, clave api and
// anahtar followed by a 24-character key were all sent to the model provider). Labels in scripts with word spaces must start a word;
// CJK, Arabic, Hebrew, Indic and Thai labels attach to neighbouring letters, so they are matched anywhere.
const SPACED_LABELS = [
    'api[ _-]?key', 'secret(?:[ _-]?key)?', 'access[ _-]?token', 'auth[ _-]?token', 'token', 'password', 'passwd', 'passcode',
    'contraseña', 'contrasena', 'clave(?: de api| api| secreta| privada)?', 'llave(?: api| secreta)?', 'secreto',
    'senha', 'chave(?: de api| api| secreta| privada)?', 'segredo',
    'mot de passe', 'mdp', 'cl[ée](?: d\'api| api| secr[eè]te)?', 'jeton',
    'passwort', 'kennwort', 'schl[uü]ssel', 'geheimnis',
    'parola(?: d\'ordine)?', 'chiave(?: api| segreta)?',
    '[sş]ifre', 'anahtar(?:ı)?', 'api anahtar[ıi]', 'gizli anahtar',
    'kata[ ]?sandi', 'sandi', 'kata laluan', 'kunci(?: api| rahasia)?', 'rahasia',
    'пароль', 'ключ(?: api)?', 'токен', 'секрет',
    'has[łl]o', 'klucz', 'wachtwoord', 'sleutel', 'l[öo]senord', 'nyckel', 'heslo', 'kl[íi][čc]', 'parol[ăa]', 'cheie', 'jelsz[óo]', 'kulcs', 'salasana', 'avain',
    'κωδικός', 'κλειδί', 'm[ậa]t kh[ẩa]u', 'kh[óo]a api',
    'nenosiri', 'ufunguo', 'siri',
];
const FREE_LABELS = [
    '密码', '口令', '密钥', '秘钥', '令牌', 'パスワード', '暗証番号', '秘密鍵', 'シークレット', 'トークン', 'APIキー', '비밀번호', '암호', '비밀키', '토큰', 'API ?키',
    'كلمة المرور', 'كلمة السر', 'كلمة سر', 'رمز المرور', 'مفتاح(?: ?ال)?(?: ?api)?', 'التوكن', 'رمز عبور', 'گذرواژه', 'کلید', 'توکن', 'پاس ?ورڈ', 'پاسورڈ', 'סיסמה', 'מפתח', 'טוקן',
    'पासवर्ड', 'कूटशब्द', 'पासकोड', 'गुप्त कुंजी', '(?:एपीआई |api )?कुंजी', 'टोकन', 'পাসওয়ার্ড', 'รหัสผ่าน', 'โทเค็น',
];
// /iu does not fold Turkish İ (U+0130) to i, so every i in a label also matches İ and ı
const ci = (src) => src.replace(/i(?![^\[]*\])/g, '[iİı]');
const LABEL = `(?:(?<![\\p{L}\\p{N}_])(?:${SPACED_LABELS.map(ci).join('|')})|(?:${FREE_LABELS.join('|')}))`;
const MARKS = '[\\u200E\\u200F\\u061C]*';
const SEP = `(\\s*${MARKS}(?:(?<![\\p{L}])(?:is|es|é|ist|est|adalah|ise)(?![\\p{L}])|[:=\\-–—：﹕]|は|是|为)?${MARKS}\\s*["'“”«»‘’]?)`;
const VALUE = '([\\p{L}\\p{M}\\p{Nd}_\\-./+=]{20,})';
const CONTEXT = new RegExp(`(${LABEL})${SEP}${VALUE}(["'“”«»‘’]?)`, 'giu');

export const PLACEHOLDER = '[REDACTED_SECRET]';

/** Returns { text, count } with credentials replaced by a placeholder. */
export function scrubSecrets(input) {
    let text = String(input ?? '');
    let count = 0;
    for (const re of KNOWN) text = text.replace(re, () => { count += 1; return PLACEHOLDER; });
    text = text.replace(CONTEXT, (m, label, mid, value, close) => {
        if (value === PLACEHOLDER || value.startsWith('[REDACTED')) return m;
        // keep ordinary long words and paths from being redacted: require a digit (any script) and a letter
        if (!(/\p{Nd}/u.test(value) && /\p{L}/u.test(value))) return m;
        count += 1;
        return `${label}${mid}${PLACEHOLDER}${close}`;
    });
    return { text, count };
}
