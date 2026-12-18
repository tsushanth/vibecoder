// The title a project gets from the prompt it was built from. It appears in My Apps, on Explore and as the name of an exported APK.

import { cutText } from './cutText.js';
import { readRootFile } from './bundleZip.js';

// Words that cannot end a title: the five-word cut often lands on one ("I need to link a site" -> "I Need To Link A").
const DANGLING = new Set(['a', 'an', 'the', 'in', 'to', 'of', 'for', 'with', 'and', 'or', 'on', 'at', 'by', 'as', 'my', 'your', 'is', 'are', 'that', 'which', 'where']);

export function deriveTitle(prompt) {
    const words = String(prompt ?? '').trim()
        // The article must be a whole word: without the trailing \s+, "an" lost only its "a" and "Build an expense tracker" became "N Expense Tracker".
        .replace(/^(?:build|create|make|design|develop)\s+(?:(?:me\s+)?(?:an?|the)\s+)?/i, '')
        .replace(/\s+(?:with|that|where|which|for|using|featuring|including|and\s+a)\s+.*/i, '')
        .split(/\s+/)
        .slice(0, 5);
    while (words.length > 1 && DANGLING.has(words[words.length - 1].toLowerCase())) words.pop();
    const title = cutText(words.join(' '), 50) || 'My App';
    return title.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// A new app may name itself (worker DESIGN_RULES_ENABLED: a short brand name in <meta name="application-name"> of index.html). That name
// replaces the title cut from the prompt, so My Apps shows "Honeycrumb" instead of "A Small Shop Page". Only for a new build; a later
// change or a title the creator typed never changes this way. Null when the app names nothing usable.

const APP_NAME_META = /<meta\s+[^>]*name\s*=\s*["']application-name["'][^>]*>/i;
const META_CONTENT = /content\s*=\s*["']([^"']{1,80})["']/i;

export function brandFromHtml(html) {
    const tag = typeof html === 'string' ? APP_NAME_META.exec(html)?.[0] : null;
    const raw = tag && META_CONTENT.exec(tag)?.[1];
    if (!raw) return null;
    const name = raw.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/[<>{}\\]/g, '').replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 30) return null;
    if (/^(my app|vibebuild|app|untitled|name)$/i.test(name)) return null;
    return name;
}

export function brandTitleFromBundle(bundleBase64) {
    const f = readRootFile(bundleBase64, 'index.html', 600000);
    return f.status === 'found' ? brandFromHtml(f.text) : null;
}
