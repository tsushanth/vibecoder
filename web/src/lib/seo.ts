// One place for the site's canonical URLs, the sitemap list and the pages kept out of search results.
// Search Console flagged "Duplicate without user-selected canonical" (2026-12-17): query-string variants such as /?ref=x, /?lang=es and
// utm links served the same page with no canonical. Every indexable page now names its own address here, without a query string.
// Kept free of '@/' imports so node --test can load it.

export const SITE_URL = 'https://vibebuild.cc';

/**
 * The absolute canonical URL of a path: no query string, no fragment, no trailing slash. The root is "https://vibebuild.cc",
 * the form Next.js renders for a root canonical (checked against `next start`), so the sitemap and the page tag are the same string.
 */
export function canonicalUrl(path: string): string {
  let p = path.split(/[?#]/)[0].trim();
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/{2,}/g, '/');
  p = p.replace(/\/+$/, '');
  return `${SITE_URL}${p}`;
}

export const BLOG_SLUGS = [
  'what-is-vibe-coding',
  'build-web-app-without-coding',
  'vibebuild-vs-bolt-vs-lovable',
  '5-apps-you-can-build-with-ai',
  'ai-app-development-best-practices',
] as const;

type ChangeFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

/** The public, indexable pages. Each one sets alternates.canonical to canonicalUrl(path); the sitemap lists exactly these. */
export const INDEXABLE_PAGES: ReadonlyArray<{ path: string; changeFrequency: ChangeFrequency; priority: number }> = [
  { path: '/', changeFrequency: 'weekly', priority: 1.0 },
  { path: '/browse', changeFrequency: 'daily', priority: 0.9 },
  { path: '/blog', changeFrequency: 'weekly', priority: 0.8 },
  ...BLOG_SLUGS.map((slug) => ({ path: `/blog/${slug}`, changeFrequency: 'monthly' as const, priority: 0.7 })),
  { path: '/from-screenshot', changeFrequency: 'monthly', priority: 0.6 },
  { path: '/about', changeFrequency: 'monthly', priority: 0.5 },
  { path: '/faq', changeFrequency: 'monthly', priority: 0.5 },
  { path: '/sms', changeFrequency: 'yearly', priority: 0.3 },
  { path: '/terms', changeFrequency: 'yearly', priority: 0.3 },
  { path: '/privacy', changeFrequency: 'yearly', priority: 0.3 },
  { path: '/delete-account', changeFrequency: 'yearly', priority: 0.2 },
];

/**
 * Pages that answer 200 but are not for search results: sign-in screens (their ?redirect= variants are duplicates), the
 * signed-in app (an empty shell to a crawler), the admin page and one-time link screens. Served with "X-Robots-Tag: noindex"
 * (next.config.ts), since most of them are client components that cannot export metadata. Next.js path patterns.
 * robots.txt still disallows /dashboard, /project/, /settings and /callback; unchanged.
 */
export const NOINDEX_PATH_PATTERNS = [
  '/login',
  '/signup',
  '/reset',
  '/callback',
  '/connect',
  '/connect/:path*',
  '/admin',
  '/admin/:path*',
  '/dashboard',
  '/dashboard/:path*',
  '/project/:path*',
  '/settings',
  '/settings/:path*',
  '/community',
  '/upgrade',
  '/welcome',
] as const;

export const NOINDEX_HEADERS = NOINDEX_PATH_PATTERNS.map((source) => ({
  source,
  headers: [{ key: 'X-Robots-Tag', value: 'noindex' }],
}));
