import test from 'node:test';
import assert from 'node:assert/strict';
import { scrubSecrets, PLACEHOLDER } from '../../lib/scrub.js';

const V = 'Ab12Cd34Ef56Gh78Ij90Kl';  // 22 chars: letters and digits, the shape of a pasted key

// label -> must be redacted (multilingual pilot 2026-11-28 found these unredacted: contraseña, şifre, senha, कूटशब्द, كلمة المرور, kata sandi, clave api, anahtar)
const LABELS = [
    'password', 'api key', 'contraseña', 'clave api', 'clave de API', 'senha', 'chave de API', 'mot de passe', 'clé API', 'Passwort', 'Kennwort',
    'şifre', 'ŞİFRE', 'parola', 'anahtar', 'API anahtarı', 'kata sandi', 'kunci API', 'пароль', 'ключ API', 'токен', 'hasło', 'wachtwoord', 'lösenord',
    'mật khẩu', 'รหัสผ่าน', 'nenosiri', 'ufunguo', '密码', '密钥', 'パスワード', 'APIキー', '비밀번호', 'API 키',
    'كلمة المرور', 'كلمة السر', 'مفتاح API', 'رمز عبور', 'گذرواژه', 'پاس ورڈ', 'סיסמה',
    'पासवर्ड', 'कूटशब्द', 'एपीआई कुंजी', 'পাসওয়ার্ড',
];
for (const label of LABELS) {
    test(`a pasted value after "${label}" is redacted`, () => {
        const r = scrubSecrets(`${label}: ${V}`);
        assert.equal(r.count, 1, r.text);
        assert.equal(r.text.includes(V), false);
        assert.ok(r.text.includes(PLACEHOLDER));
    });
}

test('other separators and sentences: full-width colon, equals, "is" words, quotes, RTL marks', () => {
    for (const s of [`密码：${V}`, `şifre=${V}`, `contraseña es ${V}`, `senha é "${V}"`, `kata sandi adalah ${V}`, `كلمة المرور:‏ ${V}`, `मेरा पासवर्ड - ${V}`, `Passwort ist ${V}`, `パスワード ${V}`]) {
        const r = scrubSecrets(s);
        assert.equal(r.count, 1, s);
        assert.equal(r.text.includes(V), false, s);
    }
});

test('non-ASCII digits count as digits, in the value and in its alphabet', () => {
    for (const v of ['Ab١٢Cd٣٤Ef٥٦Gh٧٨Ij٩٠Kl', 'Ab१२Cd३४Ef५६Gh७८Ij९०Kl', 'Ab１２Cd３４Ef５６Gh７８Ij９０Kl', 'Пароль12345678Abcdefghij']) {
        const r = scrubSecrets(`password: ${v}`);
        assert.equal(r.count, 1, v);
        assert.equal(r.text.includes(v), false, v);
    }
});

test('Turkish capitals: ŞİFRE and SİFRE and sifre', () => {
    for (const l of ['ŞİFRE', 'SIFRE', 'sifre', 'Şifre']) assert.equal(scrubSecrets(`${l}: ${V}`).count, 1, l);
});

test('ordinary prompts that merely use these words are left alone (every label, in a sentence)', () => {
    const clean = [
        'una app con medidor de fuerza de contraseña y botón para mostrar la contraseña',
        'aplicativo com senha forte e chave de segurança',
        'şifre göster düğmesi olan bir giriş formu',
        'aplikasi kata sandi dengan pengaturan ulang',
        'пароль должен содержать не менее восьми символов',
        'تطبيق لإدارة كلمة المرور وتوليد كلمات مرور قوية',
        'पासवर्ड मैनेजर ऐप बनाओ जिसमें पासवर्ड की ताकत दिखे',
        '密码强度检测器应用',
        'a quiz about the piano key of C major and the 24 keys',
        'api key: abcdefghijklmnopqrstuvwxyz',          // 26 letters, no digit: a word, not a key
        'kata sandi: pengelolaanpasswordaplikasiku',    // same
        'contraseña: 12345678901234567890',             // digits only, no letter
    ];
    for (const c of clean) { const r = scrubSecrets(c); assert.equal(r.count, 0, c); assert.equal(r.text, c); }
});

test('a label is not found inside a longer Latin word', () => {
    assert.equal(scrubSecrets(`mypassword: ${V}`).count, 0);
    assert.equal(scrubSecrets(`asenha ${V}`).count, 0);
});

test('known key formats are still redacted anywhere, in any language, with and without a label', () => {
    const k = 'AIza' + 'SyA1234567890abcdefghijklmnopqrstuvw';
    for (const s of [`usa esta llave ${k} para mapas`, `这个密钥 ${k} 用于地图`, `${k}`]) assert.equal(scrubSecrets(s).count, 1, s);
});

test('several secrets in one message are all redacted, the rest of the text is untouched', () => {
    const r = scrubSecrets(`Crea una tienda. contraseña: ${V}\nOtra línea. şifre: ${V}Zz`);
    assert.equal(r.count, 2);
    assert.match(r.text, /^Crea una tienda\. contraseña: \[REDACTED_SECRET\]\nOtra línea\. şifre: \[REDACTED_SECRET\]$/);
});
