import type { Metadata } from 'next';
import Link from 'next/link';
import { MarketingHeader, MarketingFooter } from '@/components/landing/MarketingChrome';
import { StoreBadges } from '@/components/landing/StoreBadges';
import { MobileCtaBar } from '@/components/landing/MobileCtaBar';
import { faqJsonLd, openGraphFor, USE_CASE_SLUGS } from '@/lib/seo';
import { jsonLdString } from '@/lib/browseSeo';
import { USE_CASES, type UseCaseSlug } from '@/lib/useCases';
import { ALL_FREE } from '@/lib/pricing';

// One use-case page (/use-cases/<slug>): hero with a photo, how it works, highlights, ideas, a second photo, a visible FAQ (the
// FAQPage JSON-LD repeats exactly these questions), and links to the other use cases. Copy lives in lib/useCases.ts.

/** Page metadata; the canonical itself is set in each page.tsx (the seo test checks the literal there). */
export function metadataForUseCase(slug: UseCaseSlug): Omit<Metadata, 'alternates'> {
  const uc = USE_CASES[slug];
  return {
    title: uc.metaTitle,
    description: uc.metaDescription,
    openGraph: openGraphFor(`/use-cases/${slug}`, uc.metaTitle, uc.metaDescription),
  };
}

export function UseCasePage({ slug }: { slug: UseCaseSlug }) {
  const uc = USE_CASES[slug];
  const others = USE_CASE_SLUGS.filter((s) => s !== slug).map((s) => USE_CASES[s]);

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <MarketingHeader />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(faqJsonLd(uc.faqs)) }} />

      <main>
        <section className="relative overflow-hidden px-5 pb-16 pt-12 sm:px-6 lg:pb-24 lg:pt-20">
          <div aria-hidden="true" className="pointer-events-none absolute -top-40 right-0 h-[28rem] w-[28rem] rounded-full bg-[radial-gradient(circle,rgba(255,152,0,0.16),transparent_65%)]" />
          <div aria-hidden="true" className="pointer-events-none absolute -left-32 top-32 h-[26rem] w-[26rem] rounded-full bg-[radial-gradient(circle,rgba(108,99,255,0.22),transparent_65%)]" />
          <div className="relative mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[1.05fr_0.95fr]">
            <div>
              <p className="text-sm font-semibold uppercase tracking-wider text-[#FFB547]">{uc.eyebrow}</p>
              <h1 className="mt-3 font-display text-[clamp(2.3rem,5.4vw,4.2rem)] font-bold leading-[1.04]">{uc.h1}</h1>
              <p className="mt-6 max-w-[36rem] text-lg leading-relaxed text-muted">{uc.intro}</p>
              <div className="mt-9 flex flex-wrap items-center gap-4">
                <Link href="/signup" className="rounded-lg bg-accent px-7 py-3.5 text-base font-semibold text-white transition hover:bg-accent-hover">
                  {uc.cta}
                </Link>
                <span className="text-sm text-muted">{ALL_FREE ? 'Free for now, no credit card' : 'Start free'}</span>
              </div>
              <StoreBadges />
            </div>
            <figure className="relative">
              <img
                src={uc.hero.src}
                alt={uc.hero.alt}
                width={1200}
                height={800}
                fetchPriority="high"
                className="aspect-[3/2] w-full rounded-3xl border border-border object-cover shadow-[0_30px_80px_-30px_rgba(255,152,0,0.35)]"
              />
            </figure>
          </div>
        </section>

        <section className="border-t border-border px-5 py-20 sm:px-6">
          <div className="mx-auto max-w-6xl">
            <h2 className="font-display text-3xl font-bold sm:text-4xl">How it works</h2>
            <ol className="mt-12 grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-8">
              {uc.steps.map((s, i) => (
                <li key={s.title} className="lg:pr-6">
                  <span className="font-display text-5xl font-bold text-[#FFB547]/80">{i + 1}</span>
                  <h3 className="mt-3 font-display text-xl font-semibold">{s.title}</h3>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-muted">{s.detail}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="border-t border-border px-5 py-20 sm:px-6">
          <div className="mx-auto grid max-w-6xl gap-5 sm:grid-cols-2">
            {uc.highlights.map((h) => (
              <div key={h.title} className="rounded-2xl border border-border bg-card p-6">
                <h3 className="font-display text-lg font-semibold">{h.title}</h3>
                <p className="mt-2 text-[15px] leading-relaxed text-muted">{h.detail}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="border-t border-border px-5 py-20 sm:px-6">
          <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-2">
            <img
              src={uc.photo.src}
              alt={uc.photo.alt}
              width={1200}
              height={800}
              loading="lazy"
              className="aspect-[3/2] w-full rounded-3xl border border-border object-cover"
            />
            <div>
              <h2 className="font-display text-3xl font-bold sm:text-4xl">{uc.photoCaption.title}</h2>
              <p className="mt-4 text-lg leading-relaxed text-muted">{uc.photoCaption.detail}</p>
              <h3 className="mt-10 font-display text-xl font-semibold">{uc.ideasTitle}</h3>
              <ul className="mt-4 flex flex-wrap gap-2.5">
                {uc.ideas.map((idea) => (
                  <li key={idea} className="rounded-full border border-border bg-surface px-4 py-2 text-sm text-foreground">{idea}</li>
                ))}
              </ul>
              <Link href="/browse" className="mt-6 inline-block text-sm text-accent-hover hover:underline">See apps people built on Explore</Link>
            </div>
          </div>
        </section>

        <section className="border-t border-border px-5 py-20 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <h2 className="font-display text-3xl font-bold sm:text-4xl">Questions</h2>
            <div className="mt-10 space-y-5">
              {uc.faqs.map((f) => (
                <div key={f.q} className="rounded-xl border border-border bg-card p-5">
                  <h3 className="font-display text-base font-semibold">{f.q}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{f.a}</p>
                </div>
              ))}
            </div>
            <p className="mt-6 text-sm text-muted">
              More answers in the <Link href="/faq" className="text-accent-hover hover:underline">FAQ</Link>.
            </p>
          </div>
        </section>

        <section className="border-t border-border px-5 py-20 sm:px-6">
          <div className="mx-auto max-w-6xl">
            <h2 className="font-display text-2xl font-bold">More ways to use VibeBuild</h2>
            <div className="mt-8 grid gap-5 sm:grid-cols-2">
              {others.map((o) => (
                <Link key={o.slug} href={`/use-cases/${o.slug}`} className="group flex items-center gap-5 rounded-2xl border border-border bg-card p-4 transition hover:bg-surface-hover">
                  <img src={o.hero.src} alt="" width={1200} height={800} loading="lazy" className="h-20 w-28 flex-none rounded-xl object-cover" />
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#FFB547]">{o.eyebrow}</p>
                    <p className="mt-1 font-display text-lg font-semibold group-hover:text-accent-hover">{o.h1}</p>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>

        <section className="border-t border-border px-5 py-24 sm:px-6">
          <div className="mx-auto flex max-w-6xl flex-col items-start gap-6 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="font-display text-3xl font-bold sm:text-4xl">What will you build?</h2>
            <Link href="/signup" className="rounded-lg bg-accent px-7 py-3.5 text-base font-semibold text-white transition hover:bg-accent-hover">{uc.cta}</Link>
          </div>
        </section>
      </main>

      <MarketingFooter />
      <MobileCtaBar />
    </div>
  );
}
