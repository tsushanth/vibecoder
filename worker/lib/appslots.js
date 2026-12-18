// Values only the person who made the app can give, and settings that belong to them. Deterministic: no model call.
//   - A shop that takes orders by WhatsApp needs the shop's number. It is written into the app's code, never asked of visitors or kept
//     in a visitor's browser. When it is missing, a new build (from a client that can show a question) first asks for it; skipped, the app
//     is built with a sample number and a reminder only the maker sees (the preview address), plus a line in the build notes.
//   - A shared poll needs to know how voters say who they are (type a name, or sign in): asked the same way, "type a name" by default.
//   - Every new build is told that the maker's settings (shop name, contact number, prices, poll choices) are constants in the code.
// Off unless APP_SLOTS_ENABLED is exactly "true".
import { noticeLanguage } from './devicenotice.js';

export const appSlotsOn = (env = process.env) => env.APP_SLOTS_ENABLED === 'true';

/** A number in the North American fiction range (555-01xx): it reaches nobody. */
export const SAMPLE_WHATSAPP = '12025550123';
export const SAMPLE_WHATSAPP_SHOWN = '+1 202 555 0123';
const ANSWERED = 'Before building, the person was asked and answered.';

const WHATSAPP_WORD = /whats\s?app|wa\.me|واتس\s?اب|واتساب|व्हाट्सएप|वॉट्सऐप|ватсап|вотсап|ワッツアップ|왓츠앱|whatsap/i;
const SHOP_WORD = /\b(shop|store|order|orders|ordering|menu|bakery|catalog|catalogue|sell|selling|products?|cart|bag|checkout|tienda|pedidos?|loja|encomenda|boutique|commandes?|bestell|laden|negozio|ordin|toko|pesan|dükkan|sipariş)|متجر|طلب|दुकान|ऑर्डर|магазин|заказ|店|注文|가게|주문/iu;

// Question texts, hand-written; languages without them get no deterministic question (the build uses the defaults and says so).
const Q = {
    en: {
        wa: 'What WhatsApp number should orders go to? Type it with the country code, or pick an option.',
        waSample: ['Use a sample number for now (recommended)', 'Orders go to a sample number until you tell me yours. Only you see a reminder about it.'],
        waCopy: ['Customers copy their order instead', 'No WhatsApp link: customers copy the order text and send it to you themselves.'],
        poll: 'How should people say who they are when they vote?',
        pollName: ['Just type a name (recommended)', 'Fast for everyone. Anyone with the link can vote under any name.'],
        pollSign: ['Sign in with an emailed code', "One vote per person, so votes can't be faked. Voters need an email address."],
        banner: `Only you see this: orders go to a sample WhatsApp number (${SAMPLE_WHATSAPP_SHOWN}) until you add yours. Tell VibeBuild: "Use my WhatsApp number +..."`,
        noteSample: `Orders go to a sample WhatsApp number (${SAMPLE_WHATSAPP_SHOWN}) until you tell me yours.`,
        noteNumber: (n) => `Orders open WhatsApp with the order filled in, addressed to +${n}.`,
        noteName: 'People type a name: anyone with the link can add things or vote under any name.',
    },
    es: {
        wa: '¿A qué número de WhatsApp deben llegar los pedidos? Escríbelo con el código de país, o elige una opción.',
        waSample: ['Usar un número de ejemplo por ahora (recomendado)', 'Los pedidos van a un número de ejemplo hasta que me des el tuyo. Solo tú ves un aviso.'],
        waCopy: ['Los clientes copian su pedido', 'Sin enlace de WhatsApp: los clientes copian el texto del pedido y te lo envían ellos.'],
        poll: '¿Cómo deben identificarse las personas al votar?',
        pollName: ['Solo escribir un nombre (recomendado)', 'Rápido para todos. Cualquiera con el enlace puede votar con cualquier nombre.'],
        pollSign: ['Entrar con un código por correo', 'Un voto por persona, así los votos no se pueden falsear. Hace falta un correo.'],
        banner: `Solo tú ves esto: los pedidos van a un número de WhatsApp de ejemplo (${SAMPLE_WHATSAPP_SHOWN}) hasta que añadas el tuyo. Dile a VibeBuild: "Usa mi número de WhatsApp +..."`,
        noteSample: `Los pedidos van a un número de WhatsApp de ejemplo (${SAMPLE_WHATSAPP_SHOWN}) hasta que me des el tuyo.`,
        noteNumber: (n) => `Los pedidos abren WhatsApp con el pedido escrito, dirigido a +${n}.`,
        noteName: 'Cada persona escribe un nombre: cualquiera con el enlace puede añadir cosas o votar con cualquier nombre.',
    },
    pt: {
        wa: 'Para qual número de WhatsApp os pedidos devem ir? Digite com o código do país, ou escolha uma opção.',
        waSample: ['Usar um número de exemplo por enquanto (recomendado)', 'Os pedidos vão para um número de exemplo até você me dar o seu. Só você vê um aviso.'],
        waCopy: ['Os clientes copiam o pedido', 'Sem link do WhatsApp: os clientes copiam o texto do pedido e enviam para você.'],
        poll: 'Como as pessoas devem se identificar ao votar?',
        pollName: ['Só digitar um nome (recomendado)', 'Rápido para todos. Qualquer pessoa com o link pode votar com qualquer nome.'],
        pollSign: ['Entrar com um código por e-mail', 'Um voto por pessoa, assim os votos não podem ser falsificados. É preciso um e-mail.'],
        banner: `Só você vê isto: os pedidos vão para um número de WhatsApp de exemplo (${SAMPLE_WHATSAPP_SHOWN}) até você adicionar o seu. Diga ao VibeBuild: "Use meu número de WhatsApp +..."`,
        noteSample: `Os pedidos vão para um número de WhatsApp de exemplo (${SAMPLE_WHATSAPP_SHOWN}) até você me dar o seu.`,
        noteNumber: (n) => `Os pedidos abrem o WhatsApp com o pedido escrito, para +${n}.`,
        noteName: 'Cada pessoa digita um nome: qualquer pessoa com o link pode adicionar coisas ou votar com qualquer nome.',
    },
    fr: {
        wa: 'À quel numéro WhatsApp les commandes doivent-elles arriver ? Écrivez-le avec l’indicatif du pays, ou choisissez une option.',
        waSample: ['Utiliser un numéro d’exemple pour l’instant (recommandé)', 'Les commandes vont à un numéro d’exemple jusqu’à ce que vous me donniez le vôtre. Vous seul voyez un rappel.'],
        waCopy: ['Les clients copient leur commande', 'Pas de lien WhatsApp : les clients copient le texte de la commande et vous l’envoient eux-mêmes.'],
        poll: 'Comment les gens doivent-ils s’identifier pour voter ?',
        pollName: ['Taper simplement un nom (recommandé)', 'Rapide pour tout le monde. Toute personne ayant le lien peut voter sous n’importe quel nom.'],
        pollSign: ['Se connecter avec un code reçu par e-mail', 'Un vote par personne, les votes ne peuvent donc pas être truqués. Il faut une adresse e-mail.'],
        banner: `Vous seul voyez ceci : les commandes vont à un numéro WhatsApp d’exemple (${SAMPLE_WHATSAPP_SHOWN}) tant que vous n’ajoutez pas le vôtre. Dites à VibeBuild : « Utilise mon numéro WhatsApp +... »`,
        noteSample: `Les commandes vont à un numéro WhatsApp d’exemple (${SAMPLE_WHATSAPP_SHOWN}) jusqu’à ce que vous me donniez le vôtre.`,
        noteNumber: (n) => `Les commandes ouvrent WhatsApp avec la commande remplie, adressée au +${n}.`,
        noteName: 'Chacun tape un nom : toute personne ayant le lien peut ajouter des choses ou voter sous n’importe quel nom.',
    },
    de: {
        wa: 'An welche WhatsApp-Nummer sollen Bestellungen gehen? Gib sie mit Ländervorwahl ein, oder wähle eine Option.',
        waSample: ['Vorerst eine Beispielnummer (empfohlen)', 'Bestellungen gehen an eine Beispielnummer, bis du mir deine nennst. Nur du siehst einen Hinweis.'],
        waCopy: ['Kunden kopieren ihre Bestellung', 'Kein WhatsApp-Link: Kunden kopieren den Bestelltext und schicken ihn dir selbst.'],
        poll: 'Wie sollen sich Leute beim Abstimmen ausweisen?',
        pollName: ['Einfach einen Namen eintippen (empfohlen)', 'Schnell für alle. Jeder mit dem Link kann unter jedem Namen abstimmen.'],
        pollSign: ['Mit einem Code per E-Mail anmelden', 'Eine Stimme pro Person, Stimmen lassen sich nicht fälschen. Es braucht eine E-Mail-Adresse.'],
        banner: `Nur du siehst das: Bestellungen gehen an eine WhatsApp-Beispielnummer (${SAMPLE_WHATSAPP_SHOWN}), bis du deine einträgst. Sag VibeBuild: "Nimm meine WhatsApp-Nummer +..."`,
        noteSample: `Bestellungen gehen an eine WhatsApp-Beispielnummer (${SAMPLE_WHATSAPP_SHOWN}), bis du mir deine nennst.`,
        noteNumber: (n) => `Bestellungen öffnen WhatsApp mit ausgefüllter Bestellung an +${n}.`,
        noteName: 'Alle tippen einen Namen: Jeder mit dem Link kann unter jedem Namen etwas hinzufügen oder abstimmen.',
    },
};
const textsFor = (lang) => Q[lang] || null;
const allLabels = (key) => Object.values(Q).map((t) => t[key][0].toLowerCase());

/** The request split into the person's own words and their answers (the questions themselves are never read for values). */
export function splitAnswered(words) {
    const s = String(words ?? '');
    const at = s.indexOf(ANSWERED);
    if (at === -1) return { base: s, answers: [], answered: false };
    const answers = s.slice(at + ANSWERED.length).split('\n')
        .map((l) => l.match(/^The person (chose|answered in their own words): (.*)$/))
        .filter(Boolean).map((m) => ({ chose: m[1] === 'chose', text: m[2] }));
    return { base: s.slice(0, at), answers, answered: true };
}

/** International digits of the first phone-like number in the text (8 to 15 digits), or null. A leading 00 is read as +. */
export function findPhone(text) {
    const re = /(?:\+|\b00)?\d[\d\s().-]{6,20}\d/g;
    for (const m of String(text ?? '').matchAll(re)) {
        let d = m[0].replace(/\D/g, '');
        if (m[0].startsWith('00')) d = d.slice(2);
        if (d.length >= 8 && d.length <= 15 && !/^(19|20)\d{2}$/.test(d)) return d;
    }
    return null;
}

/**
 * What this build must know. words: the person's own words (for a build after a question, with the answers).
 * group: the request's backend scope is 'group' (lib/backendneeds.js), identity its default.
 * Returns { lang, whatsapp: null | { mode: 'number'|'sample'|'copy', number, asked }, poll: null | { identity, asked } }.
 */
export function detectSlots(words, { group = null } = {}) {
    const { base, answers, answered } = splitAnswered(words);
    const lang = noticeLanguage(base);
    const said = [base, ...answers.map((a) => a.text)].join('\n');
    let whatsapp = null;
    if (WHATSAPP_WORD.test(base) && SHOP_WORD.test(base)) {
        const chose = answers.filter((a) => a.chose).map((a) => a.text.toLowerCase());
        const copy = chose.some((c) => allLabels('waCopy').some((l) => c.startsWith(l)));
        const number = copy ? null : findPhone([base, ...answers.filter((a) => !a.chose).map((a) => a.text)].join('\n'));
        whatsapp = { mode: copy ? 'copy' : number ? 'number' : 'sample', number: number || (copy ? null : SAMPLE_WHATSAPP), asked: answered };
    }
    let poll = null;
    if (group) {
        const chose = answers.filter((a) => a.chose).map((a) => a.text.toLowerCase());
        const signin = chose.some((c) => allLabels('pollSign').some((l) => c.startsWith(l)));
        poll = { identity: signin ? 'signin' : group.identity || 'name', asked: answered, explicit: answered || group.identity === 'signin' || /\b(type|enter|just) (a |their |your )?name\b|\bwithout (signing|sign|log)/i.test(said) };
    }
    return { lang, whatsapp, poll };
}

/** A question to ask before building, or null. Only for a new build, a client that can show it, and a language we have the words for. */
export function mustAskQuestion(slots, { ask, kind }) {
    if (!ask || kind !== 'generate' || !slots) return null;
    const t = textsFor(slots.lang);
    if (!t) return null;
    const opt = ([label, result]) => ({ label, result });
    if (slots.whatsapp && !slots.whatsapp.asked && slots.whatsapp.mode === 'sample') return { question: t.wa, options: [opt(t.waSample), opt(t.waCopy)] };
    if (slots.poll && !slots.poll.asked && !slots.poll.explicit) return { question: t.poll, options: [opt(t.pollName), opt(t.pollSign)] };
    return null;
}

export const CREATOR_SETTINGS_RULE = `- SETTINGS OF THE PERSON WHO MADE THE APP (shop or business name, contact number, prices, menu, opening hours, the choices in a poll): write them into the code as constants, with the values the request gives. Never build a setup or settings panel for them that visitors can see, and never keep them in localStorage: every visitor opens the app in their own browser, where such a panel is empty. Values the request does not give are sensible examples, marked as examples to replace.`;

/** Rules for this build's slots (added to the project rules of a new build). */
export function slotRules(slots) {
    const out = [CREATOR_SETTINGS_RULE];
    const wa = slots?.whatsapp;
    if (wa?.mode === 'copy') {
        out.push('- ORDERS: no WhatsApp link (the maker chose this). Each order ends with a "Copy order" button that copies a clear order text (each item, quantity, total, the customer\'s name and note); say in the app that the customer sends it to the shop themselves.');
    } else if (wa) {
        out.push(`- WHATSAPP ORDERS: the shop's WhatsApp number is ${wa.number}. Write it once in the code exactly as const WHATSAPP_NUMBER = '${wa.number}'; and send each order with the link 'https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent(the order text: each item with quantity and price, the total, and the customer's name and note), opened with a normal link or window.open. Never ask visitors for the shop's number and never show a field or setup panel for it. Keep a "Copy order" button as well, and say in the app that the order is sent only when they press send in WhatsApp.${wa.mode === 'sample' ? ' This is a sample number because the maker has not given theirs: also write const WHATSAPP_IS_SAMPLE = true; and add nothing else about it (the platform shows the maker a reminder).' : ''}`);
    }
    return out.join('\n');
}

const TEXT_FILE = /\.(html?|js|mjs)$/i;
const ownCode = (files) => Object.entries(files || {}).filter(([p, c]) => TEXT_FILE.test(p) && p.split('/').pop() !== 'vibe.js' && typeof c === 'string').map(([, c]) => c);

/** Problems with how a build used its slots: the shop number must be in the code, never asked of visitors or kept in their browser. */
export function slotProblems(files, slots) {
    const wa = slots?.whatsapp;
    if (!wa || wa.mode === 'copy') return [];
    const code = ownCode(files).join('\n');
    const problems = [];
    if (!code.includes(wa.number)) problems.push(`the shop's WhatsApp number ${wa.number} is not in the code: write const WHATSAPP_NUMBER = '${wa.number}'; and build every order link from it`);
    if (!/wa\.me\/|api\.whatsapp\.com\/send/.test(code)) problems.push("orders never open WhatsApp: build the link 'https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent(order text)");
    if (/localStorage\.setItem\(\s*['"`][^'"`]*(whats|phone|number|tel|contact)[^'"`]*['"`]/i.test(code)) problems.push("the shop's WhatsApp number is kept in localStorage, so every customer's browser has none: remove that setting and its setup panel, and use the constant WHATSAPP_NUMBER");
    return problems;
}

export const SAMPLE_NOTICE_ID = 'vibe-sample-notice';
const START = `<!-- ${SAMPLE_NOTICE_ID} -->`;
const END = `<!-- /${SAMPLE_NOTICE_ID} -->`;
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Adds the maker-only reminder about a sample WhatsApp number to index.html (shown on the preview address, never on the published one). */
export function addSampleNotice(files, slots) {
    const wa = slots?.whatsapp;
    const html = files?.['index.html'];
    if (!wa || wa.mode !== 'sample' || typeof html !== 'string' || html.includes(START)) return files;
    const t = textsFor(slots.lang) || Q.en;
    // shown only where the maker looks at the app: the preview address (prev-...) inside VibeBuild, and the automatic check
    const bar = `${START}<div id="${SAMPLE_NOTICE_ID}" role="status" hidden style="position:sticky;top:0;z-index:2147483647;background:#fff4c2;color:#3d3000;border-bottom:1px solid #e0c200;padding:8px 12px;font:14px/1.35 system-ui,sans-serif">${escape(t.banner)}</div><script>(function(){try{var h=location.hostname;if(/^prev-/.test(h)||h==='app.check.invalid'||h==='localhost'||h==='127.0.0.1')document.getElementById('${SAMPLE_NOTICE_ID}').hidden=false}catch(e){}})();</script>${END}`;
    const m = html.match(/<body[^>]*>/i);
    const out = m ? html.replace(m[0], `${m[0]}${bar}`) : `${bar}${html}`;
    return { ...files, 'index.html': out };
}

/** The sentences the build notes get for this build's slots (in the request's language when we have it). */
export function slotNotes(slots) {
    const t = textsFor(slots?.lang) || Q.en;
    const out = [];
    if (slots?.whatsapp?.mode === 'sample') out.push(t.noteSample);
    if (slots?.whatsapp?.mode === 'number') out.push(t.noteNumber(slots.whatsapp.number));
    // only in the request's own language: an English sentence in a Russian note reads as a bug (the open-question card already says it)
    if (slots?.poll?.identity === 'name' && (textsFor(slots?.lang) || !slots?.lang || slots.lang === 'en')) out.push(t.noteName);
    return out;
}

/** Notes with the slot sentences put first in "changed" (once): the API cuts each note at 400 characters, so they must not come last. */
export function withSlotNotes(notes, slots) {
    const add = slotNotes(slots).filter((s) => !(notes?.changed || '').includes(s));
    if (!add.length) return notes;
    const changed = [...add, notes?.changed].filter(Boolean).join(' ');
    return { ...(notes || {}), changed };
}
