import type { Metadata } from 'next';
import { canonicalUrl } from '@/lib/seo';
import { notFound } from 'next/navigation';
import { MarketingHeader, MarketingFooter } from '@/components/landing/MarketingChrome';

// The page is switched off: it answers 404 unless the site is built with VERIFY_BOT_PAGE=on.
const PAGE_ON = process.env.VERIFY_BOT_PAGE === 'on';

export function generateMetadata(): Metadata {
  return PAGE_ON
    ? {
        title: 'VibeBuildVerify crawler - VibeBuild',
        description: 'What the VibeBuildVerify crawler is, what it reads, how it behaves and how to ask us to stop.',
        alternates: { canonical: canonicalUrl('/verify-bot') },
      }
    : {};
}

// Where removal requests go. Set NEXT_PUBLIC_VERIFY_REMOVAL_CONTACT at build time (an email address or a URL); without it the page points to the site's contact options.
const CONTACT = (process.env.NEXT_PUBLIC_VERIFY_REMOVAL_CONTACT ?? '').trim();

export default function VerifyBotPage() {
  if (!PAGE_ON) notFound();
  return (
    <div className="min-h-screen bg-background text-foreground">
      <MarketingHeader />

      <div className="max-w-3xl mx-auto px-6 py-12">
        <h1 className="font-display text-4xl font-bold mb-6">VibeBuildVerify crawler</h1>

        <div className="space-y-8 text-muted leading-relaxed">
          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">What it is</h2>
            <p>
              VibeBuildVerify is the crawler behind an optional feature of apps built on VibeBuild: an app&apos;s signed-in user can ask for
              the general contact address a business has published on its own website. When that happens, the crawler reads a few public
              pages of that one website. Your site was visited because someone asked about your business by name.
            </p>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">What it reads and how it behaves</h2>
            <ul className="list-disc pl-6 space-y-2">
              <li>It identifies itself as <code>VibeBuildVerify/1.0</code> and links to this page.</li>
              <li>It reads your home page and at most three contact or about pages, over HTTPS only.</li>
              <li>It obeys <code>robots.txt</code>. If your <code>robots.txt</code> cannot be read, or is very large, it reads nothing. To exclude it, use <code>User-agent: VibeBuildVerify</code> with <code>Disallow: /</code>.</li>
              <li>It makes at most one request per second to your site and gives up after a few seconds.</li>
              <li>It never logs in, never submits forms and never reads private or internal addresses.</li>
            </ul>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">What it keeps</h2>
            <p>
              It returns only a general mailbox that your own site publishes (for example <code>info@</code> or <code>contact@</code>), never a
              person&apos;s address, and it never guesses an address. It does not store page text. We keep only a one-way fingerprint of an
              address so that an address you asked us not to use is never returned again.
            </p>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">Ask us to stop</h2>
            <p>
              {CONTACT
                ? <>Send the address (or the website) you want excluded to <strong className="text-foreground">{CONTACT}</strong> and we will add it to our do-not-use list.</>
                : <>Use the contact options in the footer of this site and tell us the address or website you want excluded; we will add it to our do-not-use list.</>}
            </p>
          </section>
        </div>
      </div>

      <MarketingFooter />
    </div>
  );
}
