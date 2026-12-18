import type { MetadataRoute } from 'next';
import { INDEXABLE_PAGES, canonicalUrl } from '@/lib/seo';

// Lists exactly the indexable pages, each at the same URL its page names as canonical.
export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();
  return INDEXABLE_PAGES.map(({ path, changeFrequency, priority }) => ({
    url: canonicalUrl(path),
    lastModified,
    changeFrequency,
    priority,
  }));
}
