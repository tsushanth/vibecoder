// One place for the site's canonical URLs, the sitemap list and the pages kept out of search results.
// Search Console flagged "Duplicate without user-selected canonical" (2026-12-17): query-string variants such as /?ref=x, /?lang=es and
// utm links served the same page with no canonical. Every indexable page now names its own address here, without a query string.
// Kept free of '@/' imports so node --test can load it.

export const SITE_URL = 'https://vibebuild.cc';

/** Home page title (<= 60 chars) and description (<= 155 chars), also the fallback for pages without their own. */
export const HOME_TITLE = 'VibeBuild: AI App Builder - Describe It, We Build It';
export const HOME_DESCRIPTION =
  'AI app builder: describe your app in plain words and VibeBuild builds a working app with a live link. Publish it or export it for Android.';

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

/** The site share image (app/opengraph-image.tsx). A page that sets its own openGraph replaces the inherited one, image included, so
 *  every such page builds it with openGraphFor(), which names this image again. */
export const OG_IMAGE = { url: '/opengraph-image', width: 1200, height: 630, alt: 'VibeBuild: describe an app, watch it build' } as const;

export function openGraphFor(path: string, title: string, description: string, type: 'website' | 'article' = 'website') {
  return { title, description, url: canonicalUrl(path), siteName: 'VibeBuild', type, images: [OG_IMAGE] };
}

/** Use-case pages (src/app/use-cases/<slug>/page.tsx), each written around one search phrase. Content: src/lib/useCases.ts. */
export const USE_CASE_SLUGS = ['ai-app-builder', 'build-android-app-without-code', 'turn-idea-into-app', 'build-booking-app', 'habit-tracker-app'] as const;

type ChangeFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

/** The public, indexable pages. Each one sets alternates.canonical to canonicalUrl(path); the sitemap lists exactly these. */
export const INDEXABLE_PAGES: ReadonlyArray<{ path: string; changeFrequency: ChangeFrequency; priority: number }> = [
  { path: '/', changeFrequency: 'weekly', priority: 1.0 },
  { path: '/browse', changeFrequency: 'daily', priority: 0.9 },
  { path: '/blog', changeFrequency: 'weekly', priority: 0.8 },
  ...BLOG_SLUGS.map((slug) => ({ path: `/blog/${slug}`, changeFrequency: 'monthly' as const, priority: 0.7 })),
  ...USE_CASE_SLUGS.map((slug) => ({ path: `/use-cases/${slug}`, changeFrequency: 'monthly' as const, priority: 0.8 })),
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

// Structured data (JSON-LD). Only facts that are true today: VibeBuild is published by KreativeKoalaSolutions LLC (the Texas legal name), runs on the web and on
// Android, and costs nothing while `allFree` is on (pass ALL_FREE from lib/pricing; no offer is claimed when it is off).
export const PLAY_LISTING_URL = 'https://play.google.com/store/apps/details?id=com.kreativekoala.vibecoder';

export const ORGANIZATION_JSONLD = {
  '@type': 'Organization',
  '@id': 'https://kreativekoala.llc/#organization',
  name: 'KreativeKoalaSolutions LLC',
  legalName: 'KreativeKoalaSolutions LLC',
  url: 'https://kreativekoala.llc',
} as const;

const FREE_OFFER = { '@type': 'Offer', price: '0', priceCurrency: 'USD' } as const;

/** The home page graph: the publisher, the web app and the Android app. */
export function homeJsonLd(allFree: boolean): Record<string, unknown> {
  const offers = allFree ? { offers: FREE_OFFER } : {};
  return {
    '@context': 'https://schema.org',
    '@graph': [
      ORGANIZATION_JSONLD,
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        name: 'VibeBuild',
        url: SITE_URL,
        publisher: { '@id': ORGANIZATION_JSONLD['@id'] },
      },
      {
        '@type': 'WebApplication',
        '@id': `${SITE_URL}/#webapp`,
        name: 'VibeBuild',
        url: SITE_URL,
        description: 'AI app builder: describe an app in plain words and VibeBuild builds a working web app with a live link you can share.',
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Web browser',
        publisher: { '@id': ORGANIZATION_JSONLD['@id'] },
        ...offers,
      },
      {
        '@type': 'MobileApplication',
        '@id': `${SITE_URL}/#android`,
        name: 'VibeBuild',
        url: PLAY_LISTING_URL,
        installUrl: PLAY_LISTING_URL,
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Android',
        publisher: { '@id': ORGANIZATION_JSONLD['@id'] },
        ...offers,
      },
    ],
  };
}

/** FAQPage for questions that are shown on the same page, word for word. */
export function faqJsonLd(faqs: ReadonlyArray<{ q: string; a: string }>): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  };
}

