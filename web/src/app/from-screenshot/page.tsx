import type { Metadata } from 'next';
import { canonicalUrl, openGraphFor } from '@/lib/seo';
import { MarketingHeader, MarketingFooter } from '@/components/landing/MarketingChrome';
import { FromScreenshot } from '@/components/screenshot/FromScreenshot';
import { SCREENSHOT_COPY } from '@/lib/fromScreenshotCopy';

// The receiver for "recreate this page from a screenshot": a visitor, or a later browser extension, ends up here with a picture
// (pasted with Ctrl/Cmd+V, dropped, or chosen). All wording comes from lib/fromScreenshotCopy.ts and is a draft until approved.
export const metadata: Metadata = {
  title: SCREENSHOT_COPY.metaTitle,
  description: SCREENSHOT_COPY.metaDescription,
  openGraph: openGraphFor('/from-screenshot', SCREENSHOT_COPY.metaTitle, SCREENSHOT_COPY.metaDescription),
  alternates: { canonical: canonicalUrl('/from-screenshot') },
};

export default function FromScreenshotPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <MarketingHeader />
      <main className="px-5 py-12 sm:px-6">
        <FromScreenshot />
      </main>
      <MarketingFooter />
    </div>
  );
}
