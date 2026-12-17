// A designed first impression for new builds (report item 9, 16 Dec 2026: competitors shipped brand names, photos, seeded content and idea
// chips; ours were called "A Small Shop Page" with flat emoji art). No extra model call and no image generation:
//   - rules that ask for a short invented brand name (also written to <meta name="application-name">, which the API uses as the project's
//     title), a hero, sample rows that are visibly marked "Sample" and never counted as real, and idea chips in empty states;
//   - a curated set of 22 public-domain photos (CC0 / Public Domain Mark, see assets/photos/CREDITS.json) for food and shop items. The model
//     refers to them as photos/<name>.jpg; the worker copies only the ones referenced into the app (at most 6), so apps stay self-contained
//     and work offline, and no outside image host is ever involved.
// Off unless DESIGN_RULES_ENABLED is exactly "true". The rules are added to new builds only; changes keep the app's own look.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const designOn = (env = process.env) => env.DESIGN_RULES_ENABLED === 'true';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'photos');
export const MAX_PHOTOS = 6;

/** name -> what it shows (what the model is told). Every name has assets/photos/<name>.jpg, 480x320. */
export const PHOTOS = Object.freeze({
    croissant: 'croissants', chocolate_cake: 'a chocolate cake', sponge_cake: 'a sponge cake', cupcake: 'a chocolate cupcake', cookies: 'chocolate chip cookies',
    coffee: 'a cup of black coffee', pizza: 'a pizza', burger: 'a burger with fries', salad: 'salad cups', pasta: 'a pasta salad', sandwich: 'a sandwich',
    green_smoothie: 'a green smoothie', oranges: 'a bowl of oranges and fruit', tacos: 'tacos', ice_cream_sandwich: 'an ice cream sandwich',
    handbag: 'woven handbags', candle: 'a scented candle', houseplant: 'a small plant in a white pot', mugs: 'white mugs', flowers: 'a bouquet of blue flowers',
    honey: 'a jar of honey', notebook: 'a notebook beside a laptop',
});

const REF = /\bphotos\/([a-z_]+)\.jpg\b/g;
const TEXT = /\.(html?|js|mjs|css|json)$/i;

/** The photo names the app's own text files refer to, known ones only, first seen first, at most MAX_PHOTOS. */
export function photosUsed(files) {
    const seen = [];
    for (const [p, c] of Object.entries(files || {})) {
        if (!TEXT.test(p) || typeof c !== 'string') continue;
        for (const m of c.matchAll(REF)) if (Object.hasOwn(PHOTOS, m[1]) && !seen.includes(m[1])) seen.push(m[1]);
    }
    return seen.slice(0, MAX_PHOTOS);
}

/** Adds the referenced photos to the files (as Buffers). Never throws: a photo that cannot be read is left out. */
export function injectPhotos(files, { enabled = false, dir = DIR } = {}) {
    if (!enabled || !files) return files;
    const out = { ...files };
    for (const name of photosUsed(files)) {
        const rel = `photos/${name}.jpg`;
        if (Object.hasOwn(out, rel)) continue;
        try { out[rel] = fs.readFileSync(path.join(dir, `${name}.jpg`)); } catch { /* left out; the page shows its alt text */ }
    }
    return out;
}

const META = /<meta\s+[^>]*name\s*=\s*["']application-name["'][^>]*>/i;
const CONTENT = /content\s*=\s*["']([^"']{1,80})["']/i;

/** The brand name the app gives itself in index.html (<meta name="application-name">), cleaned, or null. */
export function appNameOf(files) {
    const html = typeof files?.['index.html'] === 'string' ? files['index.html'] : '';
    const tag = META.exec(html)?.[0];
    const raw = tag && CONTENT.exec(tag)?.[1];
    if (!raw) return null;
    const name = raw.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/[<>{}\\]/g, '').replace(/\s+/g, ' ').trim();
    return name.length >= 2 && name.length <= 30 ? name : null;
}

const PHOTO_LIST = Object.entries(PHOTOS).map(([k, v]) => `${k} (${v})`).join(', ');

export const DESIGN_RULES = `
## First impression (new apps)
Make it look designed, not like a template:
- Name: invent a short brand name (1 or 2 words, easy to say, fits the idea, in the request's language; not the request's own words, never "My App" or "A Habit Tracker"). Use it in <title>, in the header, and in <meta name="application-name" content="Name"> in index.html.
- A small hero at the top: the name, one line saying what the app does, and its main action.
- Photos: local photos exist for these items, written exactly as photos/<name>.jpg (for example <img src="photos/croissant.jpg" alt="Croissants">): ${PHOTO_LIST}. When an item the app shows matches one, show the photo instead of an emoji; when a shop or menu does not say what it sells, prefer items that have a photo. At most 6, each only for an item it really shows; otherwise inline SVG or emoji. Never any other image URL.
- Sample rows: where the app starts empty (a list, a log, a board), you may show 2 or 3 example entries so it looks alive. Each carries a visible "Sample" badge, sample rows disappear when the first real entry is added or with a "Clear samples" button, and they are never saved as real data and never counted in totals, votes, streaks or results. Never invent people, voters, orders, reviews or sales.
- Empty states: a friendly line plus 2 or 3 tappable idea chips that fill in the input (for example "Drink water", "Read 10 pages").
`;

export const withDesignRules = (rules, on) => (on ? `${rules}\n${DESIGN_RULES}` : rules);
