import type { MetadataRoute } from 'next';

// Public pages are open to every crawler, including AI answer engines (named below so a later rule cannot shut them out by
// accident). Signed-in app screens, auth callbacks and the admin page and its API stay out (/api/thumb app thumbnails stay crawlable for Explore).
const DISALLOW = ['/dashboard', '/project/', '/settings', '/callback', '/admin', '/api/admin'];
const AI_CRAWLERS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot'];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: '*', allow: '/', disallow: DISALLOW },
      { userAgent: AI_CRAWLERS, allow: '/', disallow: DISALLOW },
    ],
    sitemap: 'https://vibebuild.cc/sitemap.xml',
    host: 'https://vibebuild.cc',
  };
}
