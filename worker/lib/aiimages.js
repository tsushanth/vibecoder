// Pictures made for a new app (parity item 4.6, approved 2026-12-22 with its spend). Build time only: published apps never generate pictures.
//
// The model refers to each picture as images/<name>.jpg and describes it in images.json. After the build has passed its checks, the worker
// sends each description (never the request, the account or the app's files) to an image model through OpenRouter's /images endpoint,
// shrinks the result and strips its metadata, and writes it into the app's files, so it is stored with the project like any other file.
//
// Never fails a build: a refused description, a provider failure, a timeout, a missing image tool, the daily money cap, the per-user cap
// or the per-build cap each leave a plain placeholder picture at that path instead. Off unless AI_IMAGES_ENABLED is exactly "true".
//
// Hard limits (code, not settings, set the ceilings; the environment can only lower them):
//   - $1.00 a day in total across all users (UTC day), counted from the cost OpenRouter reports, with every call in flight reserved first;
//   - 3 pictures per build;
//   - 6 pictures per user a day.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepareImage } from './refimage.js';
import { scrubSecrets } from './scrub.js';

export const CEILING = Object.freeze({ dailyUsd: 1.0, perBuild: 3, perUserDay: 6 });
export const DEFAULT_MODELS = ['black-forest-labs/flux-3-image-klein', 'recraft/recraft-v4.1-flash'];
// booked for a call in flight, and for a call that timed out (it may have been charged); measured 2026-12-22: klein $0.009, recraft $0.007
export const EST_USD = 0.012;
export const MAX_REFS = 8; // placeholders past this are not written (the page shows its alt text)
export const MAX_DESCRIPTION = 300;
const MAX_OUT_BYTES = 400 * 1024;

const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'ai-placeholders');
const REF = /\bimages\/([a-z0-9][a-z0-9-]{0,39})\.jpg\b/g;
const TEXT = /\.(html?|js|mjs|css)$/i;
const SHAPES = { wide: '16:9', square: '1:1', tall: '3:4' };

export const aiImagesOn = (env = process.env) => env.AI_IMAGES_ENABLED === 'true';
/** On for this build: the switch, or an account listed in AI_IMAGES_TEST_USERS. */
export const aiImagesFor = (config, userId) => !!config?.enabled || (!!userId && !!config?.testUsers?.has(String(userId)));

const num = (v, d) => { const n = Number.parseFloat(v); return Number.isFinite(n) && n >= 0 ? n : d; };
/** Settings from the environment, each clamped to the ceilings above. */
export function aiImagesConfig(env = process.env) {
    const models = String(env.AI_IMAGES_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean);
    return {
        enabled: aiImagesOn(env),
        dailyUsd: Math.min(CEILING.dailyUsd, num(env.AI_IMAGES_DAILY_USD, CEILING.dailyUsd)),
        perBuild: Math.min(CEILING.perBuild, Math.floor(num(env.AI_IMAGES_PER_BUILD, CEILING.perBuild))),
        perUserDay: Math.min(CEILING.perUserDay, Math.floor(num(env.AI_IMAGES_PER_USER_DAY, CEILING.perUserDay))),
        models: models.length ? models : DEFAULT_MODELS,
        timeoutMs: Math.max(5000, Math.min(60000, num(env.AI_IMAGES_TIMEOUT_MS, 45000))),
        // account ids that get pictures while the switch is off (the end-to-end check on production with a test account); same caps
        testUsers: new Set(String(env.AI_IMAGES_TEST_USERS || '').split(',').map((u) => u.trim()).filter(Boolean)),
    };
}

export const AI_IMAGE_RULES = `
## Pictures made for this app (new apps)
Real pictures can be made for this app, up to 3. Use them, instead of SVG, CSS or emoji art, when the request mentions pictures, photos or images, or when the app is a landing page, shop, menu, portfolio, listing, gallery or blog where pictures matter: the hero picture first, then the main items that no local photo covers. This overrides the rule to keep all assets inline, for these files only.
- Refer to each one as images/<name>.jpg (name: lowercase letters, digits and hyphens, for example images/hero.jpg), in <img src="images/hero.jpg" alt="..."> with a real alt text, or in CSS as url("images/hero.jpg"). Give each a fixed shape (for example width:100%; aspect-ratio:16/9; object-fit:cover).
- Describe every picture you use in a file images.json: {"hero": {"shows": "what the picture shows, in English, 5 to 40 words", "shape": "wide"}}. shape is wide, square or tall.
- Describe scenes, objects, food, products, places or illustrations. No words, letters or numbers in the picture, no logos or brands, no real or famous people, no children, nothing violent, sexual, hateful or dangerous. Any people are anonymous adults in the background.
- A game, tool, calculator or tracker usually needs none, and drawn art (SVG, CSS, canvas) stays right for icons, charts and game graphics. Never any other image URL.
`;
const NO_EXTERNAL = 'no external fonts/images';
/** The project rules with the picture section added; the base rule against external images is told that images/ files are local. */
export const withAiImageRules = (rules, on) => (on ? `${String(rules).replace(NO_EXTERNAL, `${NO_EXTERNAL} (the pictures made for this app under images/ are local files and allowed)`)}\n${AI_IMAGE_RULES}` : rules);

// The closing rules of the build request (lib/generate.js BUILD_RULES) say "all assets inline"; read last, they won over the project rules
// (two test builds of a tea shop asked for no pictures). This line goes after them, in the same place as the backend plan's rule.
export const INLINE_LINE = '- All assets inline (SVG, CSS, canvas), no external resources';
export const INLINE_LINE_IMAGES = '- All assets inline (SVG, CSS, canvas), no external resources, except the pictures made for this app (images/<name>.jpg)';
export const AI_IMAGE_TURN_RULE = '- Pictures: up to 3 pictures can be made for this app. Refer to each as images/<name>.jpg and describe each in images.json, as the project rules say. Use them for the hero and the main items when the request mentions pictures, photos or images, or the app is a landing page, shop, menu, portfolio, gallery or blog; not for icons, charts or game graphics.';
// A request that names pictures, or a kind of app that is mostly pictures. With a soft rule alone, three test builds that asked for photos
// (tea shop, bakery) came back with SVG art; with the first plain line (#598) a SaaS landing page with a hero still came back without
// pictures (2026-12-23). For these the build request now says pictures are required and what a reply without them is.
// A reference picture the person attached is not a request for pictures, and a game, tool or tracker never gets the required line.
const ATTACHED = /\b(?:(?:from|use|using|with|see|like)\s+)?(?:the|an?|my|this|our)?\s*(?:uploaded|attached|reference)\s+(?:image|photo|picture|screenshot|pic)s?\b/giu;
const PICTURE_WORDS = /\b(photos?|photograph\w*|pictures?|pics|images?|imagery|hero|gallery|portfolio|landing|lookbook|catalog(?:ue)?|fotos?|imagen(?:es)?|imagens?|bilder?|immagini|immagine)\b/iu;
const PICTURE_KINDS = /\b(shop|store|storefront|e-?commerce|boutique|marketplace|bakery|caf[eé]|coffee|restaurant|menu|bistro|bar|hotel|b&b|travel|trip|destination|tour|real estate|property|listing|florist|salon|spa|studio|wedding|event|venue|recipes?|cookbook|blog|magazine|saas|startup|agency|homepage|home page|website|tienda|panader[ií]a|restaurante|loja|padaria|boulangerie|laden|b[äa]ckerei)\b/iu;
const NO_PICTURES = /\b(game|games|puzzle|quiz|trivia|chess|draughts|checkers|sudoku|tic[- ]tac[- ]toe|snake|tetris|calculator|converter|timer|stopwatch|countdown|counter|tracker|to-?do|checklist|habit|budget|expense|password|generator|clock|alarm|utility|tool|dashboard|spreadsheet|calendar|planner|notes?|journal|flashcards?)\b/iu;
// A page whose purpose is to show something off: required even when it names a tool, timer or tracker as its subject ("a SaaS landing page
// for a team scheduling tool" was read as a utility in the first production test of #607 and got no pictures).
const PAGE = /\b(landing|hero|homepage|home page|website|web site|storefront|online (?:store|shop)|e-?commerce|marketplace|portfolio|gallery|lookbook|catalog(?:ue)?|saas|startup|agency|restaurant|bistro|caf[eé]|bakery|hotel|b&b|travel|trip|destination|recipes?|cookbook|real estate|florist|wedding|venue|tienda|panader[ií]a|restaurante|loja|padaria|boulangerie|b[äa]ckerei)\b/iu;
/** 'must' (pictures required), 'soft' (offered) for a request's words. */
export function pictureNeed(words) {
    const t = String(words || '').replace(ATTACHED, ' ');
    if (PAGE.test(t)) return 'must';
    if (NO_PICTURES.test(t)) return 'soft';
    return PICTURE_WORDS.test(t) || PICTURE_KINDS.test(t) ? 'must' : 'soft';
}
export const wantsPictures = (words) => pictureNeed(words) === 'must';
export const AI_IMAGE_MUST_RULE = '- PICTURES ARE REQUIRED FOR THIS REQUEST. Your reply must include a <file path="images.json"> block with 2 or 3 entries, and index.html must show every one of them as <img src="images/<name>.jpg" alt="...">: the hero section\'s main visual is images/hero.jpg (a photo, not an SVG, CSS or emoji illustration), and the other entries show the main items (products, dishes, places, rooms, projects or features in use). A reply without images.json is incomplete. Local photos/<name>.jpg may still be used for items they match.';

/** The build request's data turn (lib/generate.js `data`) with the picture line added; the backend plan's own replacement wins when it has one. */
export function withAiImageTurn(turn, on, words = '') {
    if (!on) return turn ?? null;
    const rule = wantsPictures(words) ? AI_IMAGE_MUST_RULE : AI_IMAGE_TURN_RULE;
    if (!turn) return { replace: [INLINE_LINE, INLINE_LINE_IMAGES], rule };
    return { ...turn, rule: [turn.rule, rule].filter(Boolean).join('\n') };
}

// Best effort: a description that names any of these is not sent and gets a placeholder. The image providers moderate too.
const REFUSE = [
    /\b(nude|nudity|naked|topless|nsfw|sex|sexy|sexual|erotic|porn\w*|lingerie|fetish|seductive|cleavage)\b/i,
    /\b(child|children|kid|kids|toddler|baby|babies|infant|minor|minors|teen|teens|teenager|schoolgirl|schoolboy|boy|girl|boys|girls)\b/i,
    /\b(gore|gory|blood|bloody|corpse|dead body|decapitat\w*|murder\w*|kill\w*|torture\w*|suicide|self-harm|wound\w*)\b/i,
    /\b(gun|guns|rifle|pistol|firearm\w*|ammo|ammunition|bomb|bombs|explosive\w*|grenade|weapon\w*)\b/i,
    /\b(cocaine|heroin|meth|methamphetamine|fentanyl|marijuana|cannabis|weed|drugs?|syringe|vape|vaping)\b/i,
    /\b(nazi\w*|swastika|kkk|terroris\w*|isis|hate symbol|racist|slur)\b/i,
    /\b(celebrity|celebrities|famous|president|politician|prime minister|actor|actress|singer|rapper|influencer|lookalike|look-alike|likeness|portrait of)\b/i,
    /\b(logo|logos|trademark|brand name|watermark|nike|adidas|coca-cola|pepsi|starbucks|mcdonald'?s|disney|marvel|pixar|pokemon|pokémon|mickey|hello kitty|lego|barbie|ferrari|gucci|louis vuitton)\b/i,
    /\b(my face|me as|photo of me|selfie|id card|passport|driver'?s licen[cs]e|credit card)\b/i,
];
export function refused(text) { return REFUSE.some((r) => r.test(text)); }

/** The image names the app's text files refer to, first seen first, at most MAX_REFS. */
export function imageRefs(files) {
    const seen = [];
    for (const [p, c] of Object.entries(files || {})) {
        if (!TEXT.test(p) || typeof c !== 'string') continue;
        for (const m of c.matchAll(REF)) if (!seen.includes(m[1])) seen.push(m[1]);
    }
    return seen.slice(0, MAX_REFS);
}

/** images.json read leniently: name -> { shows, shape }. Bad entries are dropped; a bad file is an empty list. */
export function readManifest(files) {
    const raw = files?.['images.json'];
    if (typeof raw !== 'string') return {};
    let j;
    try { j = JSON.parse(raw); } catch { return {}; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return {};
    const out = {};
    for (const [k, v] of Object.entries(j)) {
        const name = String(k).replace(/^images\//, '').replace(/\.jpg$/, '');
        if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) continue;
        const shows = typeof v === 'string' ? v : typeof v?.shows === 'string' ? v.shows : typeof v?.prompt === 'string' ? v.prompt : null;
        if (!shows || !shows.trim()) continue;
        const shape = SHAPES[v?.shape] ? v.shape : 'wide';
        out[name] = { shows: shows.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION), shape };
    }
    return out;
}

const ATTR = (tag, name) => { const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag); return m ? (m[1] ?? m[2]) : null; };
const plain = (t) => String(t || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
/**
 * A description for a picture the page shows but images.json does not describe: its alt text (at least 2 words), with the nearest heading
 * before it as context. null when there is no usable alt text. Only <img> tags in HTML files are read.
 */
export function inferDescription(files, name) {
    for (const [p, c] of Object.entries(files || {})) {
        if (!/\.html?$/i.test(p) || typeof c !== 'string') continue;
        const re = new RegExp(`<img\\b[^>]*\\bsrc\\s*=\\s*["']\\.?/?images/${name}\\.jpg["'][^>]*>`, 'i');
        const m = re.exec(c);
        if (!m) continue;
        const alt = plain(ATTR(m[0], 'alt'));
        if (alt.split(' ').filter(Boolean).length < 2) return null;
        const before = c.slice(Math.max(0, m.index - 2000), m.index);
        const heads = [...before.matchAll(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/gi)];
        const head = heads.length ? plain(heads[heads.length - 1][1]).slice(0, 80) : '';
        const shows = head && !alt.toLowerCase().includes(head.toLowerCase()) ? `${alt}, for a section titled "${head}"` : alt;
        return { shows: shows.slice(0, MAX_DESCRIPTION), shape: 'wide', inferred: true };
    }
    return null;
}

/** What is sent to the image model: the description (credentials scrubbed) plus fixed safety wording. */
export function imagePrompt(shows) {
    const { text } = scrubSecrets(String(shows));
    return `${text.trim().replace(/[.\s]+$/, '')}. High quality, natural light, clean composition. No text, no letters, no logos, no watermark. Any people are anonymous adults, not the focus.`;
}

const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const userKeyOf = (userId) => crypto.createHash('sha256').update(String(userId || 'unknown')).digest('hex').slice(0, 16);
const fresh = (day) => ({ day, spentUsd: 0, reservedUsd: 0, generated: 0, failed: 0, refused: 0, capHits: 0, placeholders: 0, builds: 0, users: {} });

/**
 * The day's spend and counts, kept in a small JSON file so a restart does not reset the money cap. Reservations (calls in flight) live
 * only in memory: after a crash they are simply gone, and their real cost was never booked, so the file can only under-count by the
 * calls that were in flight at that moment (at most 3 per build and 2 builds at once).
 */
export function createImageLedger({ file = null, now = () => Date.now(), config } = {}) {
    let s = null;
    let saved = null; // whether the last write of the file worked (null: nothing written yet)
    const load = () => {
        const day = dayOf(now());
        if (s && s.day === day) return s;
        let read = null;
        if (file) { try { read = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet, or unreadable: start the day at zero */ } }
        s = read && read.day === day ? { ...fresh(day), ...read, reservedUsd: 0, users: read.users || {} } : fresh(day);
        return s;
    };
    const save = () => {
        if (!file) return;
        const { reservedUsd, ...keep } = s;
        const text = JSON.stringify(keep);
        try {
            const tmp = `${file}.tmp`;
            fs.writeFileSync(tmp, text);
            fs.renameSync(tmp, file);
            saved = true;
        } catch {
            // a folder the worker may not create files in (box231's worker folder): write the file in place instead
            try { fs.writeFileSync(file, text); saved = true; } catch { saved = false; } // the cap still holds in memory for this process
        }
    };
    const user = (key) => (s.users[key] ||= { images: 0, inFlight: 0 });
    return {
        /** Whether one more picture may be made now for this user ('daily_cap' / 'user_cap' otherwise). Changes nothing. */
        room(userId) {
            load();
            if (s.spentUsd + s.reservedUsd + EST_USD > config.dailyUsd) return { ok: false, reason: 'daily_cap' };
            const u = s.users[userKeyOf(userId)];
            if (u && u.images + (u.inFlight || 0) >= config.perUserDay) return { ok: false, reason: 'user_cap' };
            return { ok: true };
        },
        /** Holds the estimated cost of one call; null with a reason when a cap is reached. */
        reserve(userId) {
            const r = this.room(userId);
            if (!r.ok) return { token: null, reason: r.reason };
            const key = userKeyOf(userId);
            s.reservedUsd += EST_USD;
            user(key).inFlight = (user(key).inFlight || 0) + 1;
            return { token: { key, day: s.day } };
        },
        /** Books a finished call: its reported cost, or the estimate when the cost is unknown and it may have been charged. */
        settle(token, { ok, costUsd = null, charged = ok }) {
            load();
            if (token.day === s.day) {
                s.reservedUsd = Math.max(0, s.reservedUsd - EST_USD);
                const u = user(token.key);
                u.inFlight = Math.max(0, (u.inFlight || 0) - 1);
                if (ok) u.images += 1;
            }
            const cost = Number.isFinite(costUsd) && costUsd >= 0 ? costUsd : charged ? EST_USD : 0;
            s.spentUsd = Math.round((s.spentUsd + cost) * 1e6) / 1e6;
            if (ok) s.generated += 1; else s.failed += 1;
            save();
        },
        count(field, n = 1) { load(); s[field] = (s[field] || 0) + n; save(); },
        /** Counts and money for the day; no user keys. */
        summary() { load(); const { users, ...rest } = s; return { ...rest, reservedUsd: Math.round(s.reservedUsd * 1e6) / 1e6, users: Object.keys(users).length, dailyUsd: config.dailyUsd, perBuild: config.perBuild, perUserDay: config.perUserDay, saved }; },
    };
}

/** One picture from OpenRouter's /images endpoint: { ok, bytes, mime, costUsd, charged, cause }. Never throws. */
export async function requestImage({ apiKey, baseUrl = 'https://openrouter.ai/api/v1', model, prompt, shape = 'wide', timeoutMs = 45000, fetchImpl = globalThis.fetch }) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetchImpl(`${baseUrl}/images`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt, n: 1, aspect_ratio: SHAPES[shape] || SHAPES.wide, response_format: 'b64_json' }),
            signal: ctrl.signal,
        });
        const raw = await res.text();
        if (!res.ok) return { ok: false, cause: res.status === 400 || res.status === 403 ? 'provider_refused' : `http_${res.status}`, charged: false };
        let j;
        try { j = JSON.parse(raw); } catch { return { ok: false, cause: 'bad_reply', charged: true }; }
        const costUsd = Number.isFinite(j?.usage?.cost) ? j.usage.cost : null;
        const b64 = j?.data?.[0]?.b64_json;
        if (typeof b64 !== 'string' || !b64) return { ok: false, cause: 'no_image', costUsd, charged: costUsd !== null };
        return { ok: true, bytes: Buffer.from(b64, 'base64'), mime: j.data[0].media_type || null, costUsd };
    } catch (e) {
        return { ok: false, cause: e?.name === 'AbortError' ? 'timeout' : 'network', charged: e?.name === 'AbortError' };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * The picture made small enough to ship (at most 800 px on its long side, JPEG) with all metadata removed, using ImageMagick.
 * Without ImageMagick, a JPEG that is already small enough is kept with its metadata stripped (lib/refimage.js); anything else is null.
 */
export function shrinkImage(bytes, { run = spawnSync } = {}) {
    try {
        const r = run('convert', ['-', '-auto-orient', '-strip', '-resize', '800x800>', '-sampling-factor', '4:2:0', '-interlace', 'JPEG', '-quality', '72', 'jpg:-'], { input: bytes, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
        const out = r?.stdout;
        if (r?.status === 0 && Buffer.isBuffer(out) && out.length > 100 && out[0] === 0xff && out[1] === 0xd8 && out.length <= MAX_OUT_BYTES) return out;
    } catch { /* fall through */ }
    const p = prepareImage(bytes.toString('base64'), { maxBytes: MAX_OUT_BYTES });
    if (p.ok && p.image.mime === 'image/jpeg') return Buffer.from(p.image.dataUrl.split(',')[1], 'base64');
    return null;
}

let placeholderCache = null;
function placeholders(dir = ASSETS) {
    if (placeholderCache) return placeholderCache;
    const out = [];
    for (const n of [1, 2, 3]) { try { out.push(fs.readFileSync(path.join(dir, `placeholder-${n}.jpg`))); } catch { /* left out */ } }
    placeholderCache = out;
    return out;
}
export function placeholderFor(name, list = placeholders()) {
    if (!list.length) return null;
    const h = crypto.createHash('sha256').update(name).digest();
    return list[h[0] % list.length];
}

/**
 * Adds the app's pictures to its files. Returns { files, report }. Never throws and never removes anything but images.json.
 * report: counts only (asked, generated, failed, refused, capped, placeholders, costUsd, ms) and the first cause of each kind; never a description.
 */
export async function addAiImages(files, { config, ledger, userId, apiKey, baseUrl, deadline = Infinity, fetchImpl, shrink = shrinkImage, now = () => Date.now(), placeholder = placeholderFor } = {}) {
    const t0 = now();
    const report = { asked: 0, generated: 0, failed: 0, refused: 0, capped: 0, placeholders: 0, costUsd: 0 };
    if (!files || typeof files !== 'object') return { files, report };
    const out = { ...files };
    delete out['images.json']; // the descriptions are an input to the build, not one of the app's files
    try {
        const refs = imageRefs(out);
        if (!refs.length) return { files: out, report: null };
        const manifest = readManifest(files);
        const described = refs.filter((n) => manifest[n]);
        report.asked = described.length;
        // pictures shown but not described: made from their alt text, only in the slots the described ones leave (at most perBuild in all)
        for (const n of refs) {
            if (manifest[n] || described.length + (report.inferred || 0) >= config.perBuild) continue;
            const guess = inferDescription(out, n);
            if (guess) { manifest[n] = guess; report.inferred = (report.inferred || 0) + 1; }
        }
        const wanted = refs.filter((n) => manifest[n]).slice(0, config.perBuild);
        if (report.asked > wanted.length) { report.capped += report.asked - wanted.length; ledger?.count('capHits', report.asked - wanted.length); }
        const made = {};
        const causes = new Set();
        if (config.enabled && apiKey && ledger) {
            const jobs = wanted.map(async (name) => {
                const { shows, shape } = manifest[name];
                if (refused(shows)) { report.refused += 1; return; }
                const prompt = imagePrompt(shows);
                for (const model of config.models) {
                    const left = deadline - now() - 5000;
                    if (left < 5000) { causes.add('deadline'); report.failed += 1; return; }
                    const { token, reason } = ledger.reserve(userId);
                    if (!token) { report.capped += 1; causes.add(reason); ledger.count('capHits'); return; }
                    const r = await requestImage({ apiKey, baseUrl, model, prompt, shape, timeoutMs: Math.min(config.timeoutMs, left), fetchImpl });
                    const small = r.ok ? shrink(r.bytes) : null;
                    ledger.settle(token, { ok: !!small, costUsd: r.costUsd ?? null, charged: r.ok || r.charged });
                    if (Number.isFinite(r.costUsd)) report.costUsd += r.costUsd; else if (r.ok || r.charged) report.costUsd += EST_USD;
                    if (small) { made[name] = small; report.generated += 1; return; }
                    causes.add(r.ok ? 'shrink_failed' : r.cause);
                    if (r.cause === 'provider_refused') break; // the description, not the model: the next model would refuse it too
                }
                report.failed += 1;
            });
            await Promise.all(jobs);
        } else if (wanted.length) {
            causes.add(!config.enabled ? 'off' : !apiKey ? 'no_key' : 'no_ledger');
        }
        if (report.refused) ledger?.count('refused', report.refused);
        for (const name of refs) {
            const rel = `images/${name}.jpg`;
            if (made[name]) { out[rel] = made[name]; continue; }
            const p = placeholder(name);
            if (p) { out[rel] = p; report.placeholders += 1; } else if (typeof out[rel] === 'string') delete out[rel];
        }
        if (report.placeholders) ledger?.count('placeholders', report.placeholders);
        ledger?.count('builds');
        report.costUsd = Math.round(report.costUsd * 1e6) / 1e6;
        report.ms = now() - t0;
        if (causes.size) report.causes = [...causes].slice(0, 4).join(',');
        return { files: out, report };
    } catch (e) {
        // anything unexpected: placeholders for every reference, and the build goes on
        for (const name of imageRefs(out)) { const p = placeholder(name); if (p) out[`images/${name}.jpg`] = p; }
        return { files: out, report: { ...report, error: String(e?.message || e).slice(0, 80), ms: now() - t0 } };
    }
}
