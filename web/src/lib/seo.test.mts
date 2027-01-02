import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOG_SLUGS, HOME_DESCRIPTION, HOME_TITLE, INDEXABLE_PAGES, NOINDEX_HEADERS, NOINDEX_PATH_PATTERNS, SITE_URL, USE_CASE_SLUGS, canonicalUrl, faqJsonLd, homeJsonLd } from './seo.ts';
import { USE_CASES } from './useCases.ts';

const APP_DIR = fileURLToPath(new URL('../app/', import.meta.url));

test('canonicalUrl is absolute, drops the query and fragment, and has one trailing-slash form', () => {
  assert.equal(canonicalUrl('/'), 'https://vibebuild.cc');
  assert.equal(canonicalUrl(''), 'https://vibebuild.cc');
  assert.equal(canonicalUrl('/?ref=x'), 'https://vibebuild.cc');
  assert.equal(canonicalUrl('/?lang=es&utm_source=x'), 'https://vibebuild.cc');
  assert.equal(canonicalUrl('/about'), 'https://vibebuild.cc/about');
  assert.equal(canonicalUrl('/about/'), 'https://vibebuild.cc/about');
  assert.equal(canonicalUrl('about'), 'https://vibebuild.cc/about');
  assert.equal(canonicalUrl('/faq?utm_campaign=y#q2'), 'https://vibebuild.cc/faq');
  assert.equal(canonicalUrl('//blog//what-is-vibe-coding/'), 'https://vibebuild.cc/blog/what-is-vibe-coding');
  assert.equal(SITE_URL, 'https://vibebuild.cc');
});

/** Every page.tsx under src/app as its route path (route groups like "(app)" removed). */
function pageRoutes(): Array<{ route: string; file: string }> {
  const out: Array<{ route: string; file: string }> = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name === 'page.tsx') {
        const segs = relative(APP_DIR, dir).split(sep).filter((s) => s && !/^\(.*\)$/.test(s));
        out.push({ route: `/${segs.join('/')}`, file: full });
      }
    }
  };
  walk(APP_DIR);
  return out;
}

function patternMatches(pattern: string, route: string): boolean {
  if (pattern.endsWith('/:path*')) {
    const base = pattern.slice(0, -'/:path*'.length);
    return route === base || route.startsWith(`${base}/`);
  }
  return pattern === route;
}

const noindexed = (route: string) => NOINDEX_PATH_PATTERNS.some((p) => patternMatches(p, route));
// Pages switched off by default (answer 404) that set a canonical only when switched on.
const OFF_BY_DEFAULT = new Set(['/verify-bot']);

test('every page is either indexable with its own canonical, or noindex', () => {
  const indexable = new Set(INDEXABLE_PAGES.map((p) => p.path));
  for (const { route, file } of pageRoutes()) {
    const src = readFileSync(file, 'utf8');
    const isDynamicBlog = route === '/blog/[slug]';
    if (noindexed(route)) {
      assert.ok(!indexable.has(route), `${route} is both noindex and in the sitemap`);
      assert.ok(!/canonical/.test(src), `${route} is noindex and should not set a canonical`);
      continue;
    }
    assert.ok(indexable.has(route) || isDynamicBlog || OFF_BY_DEFAULT.has(route), `${route} has no decision: add it to INDEXABLE_PAGES or NOINDEX_PATH_PATTERNS in src/lib/seo.ts`);
    const expected = isDynamicBlog ? 'canonicalUrl(`/blog/${slug}`)' : `canonicalUrl('${route}')`;
    assert.ok(src.includes(`alternates: { canonical: ${expected} }`), `${route} must set alternates.canonical to ${expected}`);
  }
});

test('the sitemap lists each indexable page once, at its canonical URL', () => {
  const urls = INDEXABLE_PAGES.map((p) => canonicalUrl(p.path));
  assert.equal(new Set(urls).size, urls.length);
  for (const u of urls) {
    assert.ok(u === SITE_URL || u.startsWith(`${SITE_URL}/`));
    assert.ok(!u.includes('?'));
    assert.ok(!u.endsWith('/'));
  }
  assert.ok(urls.includes('https://vibebuild.cc'));
  const sitemapSrc = readFileSync(join(APP_DIR, 'sitemap.ts'), 'utf8');
  assert.ok(sitemapSrc.includes('INDEXABLE_PAGES') && sitemapSrc.includes('canonicalUrl(path)'), 'sitemap.ts must be built from INDEXABLE_PAGES and canonicalUrl');
});

test('the sitemap blog slugs are exactly the blog posts that exist (no canonical or sitemap entry for a 404)', () => {
  const src = readFileSync(join(APP_DIR, 'blog', '[slug]', 'page.tsx'), 'utf8');
  const slugs = [...src.matchAll(/^ {2}'([a-z0-9-]+)': \{$/gm)].map((m) => m[1]);
  assert.deepEqual([...slugs].sort(), [...BLOG_SLUGS].sort());
});

test('noindex pages get an X-Robots-Tag header, and indexable pages do not', () => {
  assert.equal(NOINDEX_HEADERS.length, NOINDEX_PATH_PATTERNS.length);
  for (const h of NOINDEX_HEADERS) assert.deepEqual(h.headers, [{ key: 'X-Robots-Tag', value: 'noindex' }]);
  for (const r of ['/login', '/signup', '/dashboard', '/project/abc', '/project/new', '/settings', '/connect/callback', '/admin']) {
    assert.ok(noindexed(r), `${r} should be noindex`);
  }
  for (const { path } of INDEXABLE_PAGES) assert.ok(!noindexed(path), `${path} is indexable but matches a noindex pattern`);
});

test('home and use-case titles and descriptions fit search results (<= 60 / <= 155 chars), ASCII only', () => {
  const pairs: Array<[string, string]> = [[HOME_TITLE, HOME_DESCRIPTION], ...USE_CASE_SLUGS.map((s) => [USE_CASES[s].metaTitle, USE_CASES[s].metaDescription] as [string, string])];
  for (const [t, d] of pairs) {
    assert.ok(t.length <= 60, `title too long (${t.length}): ${t}`);
    assert.ok(d.length <= 155, `description too long (${d.length}): ${d}`);
  }
  assert.equal(new Set(pairs.map((p) => p[0])).size, pairs.length, 'titles must be unique');
  assert.ok(/^[\x20-\x7E]*$/.test(JSON.stringify(USE_CASES)), 'use-case copy must be ASCII');
});

test('every use case has its page file and photos that exist', () => {
  for (const slug of USE_CASE_SLUGS) {
    assert.equal(USE_CASES[slug].slug, slug);
    assert.ok(INDEXABLE_PAGES.some((p) => p.path === `/use-cases/${slug}`));
    for (const img of [USE_CASES[slug].hero, USE_CASES[slug].photo]) {
      assert.ok(statSync(fileURLToPath(new URL(`../../public${img.src}`, import.meta.url))).size > 10_000, img.src);
      assert.ok(img.alt.length > 10);
    }
  }
});

test('JSON-LD: publisher is KreativeKoala, the free offer appears only while all-free is on', () => {
  const free = homeJsonLd(true) as { '@graph': Array<Record<string, unknown>> };
  const paid = homeJsonLd(false) as { '@graph': Array<Record<string, unknown>> };
  assert.equal(free['@graph'][0].name, 'KreativeKoalaSolutions LLC');
  assert.equal(free['@graph'][0].legalName, 'KreativeKoalaSolutions LLC');
  assert.ok(free['@graph'].some((n) => n['@type'] === 'MobileApplication' && n.operatingSystem === 'Android' && n.offers));
  assert.ok(paid['@graph'].every((n) => !('offers' in n)));
  const faq = faqJsonLd([{ q: 'Q?', a: 'A.' }]) as { mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> };
  assert.deepEqual(faq.mainEntity.map((e) => [e.name, e.acceptedAnswer.text]), [['Q?', 'A.']]);
});
