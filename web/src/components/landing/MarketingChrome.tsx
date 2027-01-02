import Link from 'next/link';
import { GaugemintTag } from '@/components/analytics/GaugemintTag';
import { CloudflareBeacon } from '@/components/analytics/CloudflareBeacon';
import { ALL_FREE } from '@/lib/pricing';

// Header and footer of the public pages (landing, about, faq, blog, browse, legal). Same palette and logo as the app.
//
// The footer also carries the Gaugemint tag (our own cookieless visit counter). Keep it here and nowhere else: this
// component is rendered only by public marketing pages, so signed-in app screens and auth pages never load it on a
// direct visit. Do not move it into the root layout. The one other place that loads it is the bare /connect page (no account state, no
// Telegram id in the address), see app/connect/page.tsx.

export function MarketingHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/85 px-5 backdrop-blur-md sm:px-6">
      <div className="mx-auto flex max-w-6xl items-center justify-between py-3.5">
        <Link href="/" className="flex items-center gap-2.5 font-display text-[19px] font-semibold text-foreground">
          <img src="/favicon-32x32.png" alt="" className="h-7 w-7 rounded-lg" />
          VibeBuild
        </Link>
        <nav className="flex items-center gap-6" aria-label="Main">
          <Link href="/browse" className="hidden text-sm text-muted transition hover:text-foreground sm:inline">Explore</Link>
          <Link href="/#pricing" className="hidden text-sm text-muted transition hover:text-foreground sm:inline">{ALL_FREE ? 'Free' : 'Pricing'}</Link>
          <Link href="/blog" className="hidden text-sm text-muted transition hover:text-foreground sm:inline">Blog</Link>
          <Link href="/login" className="text-sm text-muted transition hover:text-foreground">Sign in</Link>
          <Link href="/signup" className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white transition hover:bg-accent-hover">
            Get started
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function MarketingFooter() {
  return (
    <footer className="border-t border-border px-5 pb-28 pt-10 sm:px-6 md:pb-10">
      <GaugemintTag />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <Link href="/" className="flex items-center gap-2 font-display text-base font-semibold text-foreground">
          <img src="/favicon-32x32.png" alt="" className="h-5 w-5 rounded" />
          VibeBuild
        </Link>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-muted">
          <Link href="/browse" className="transition hover:text-foreground">Explore</Link>
          <Link href="/blog" className="transition hover:text-foreground">Blog</Link>
          <Link href="/about" className="transition hover:text-foreground">About</Link>
          <Link href="/faq" className="transition hover:text-foreground">FAQ</Link>
          <Link href="/use-cases/ai-app-builder" className="transition hover:text-foreground">AI app builder</Link>
          <Link href="/use-cases/build-android-app-without-code" className="transition hover:text-foreground">Android apps</Link>
          <Link href="/use-cases/turn-idea-into-app" className="transition hover:text-foreground">Idea to app</Link>
          <Link href="/use-cases/build-booking-app" className="transition hover:text-foreground">Booking apps</Link>
          <Link href="/use-cases/habit-tracker-app" className="transition hover:text-foreground">Habit trackers</Link>
          <Link href="/terms" className="transition hover:text-foreground">Terms</Link>
          <Link href="/privacy" className="transition hover:text-foreground">Privacy</Link>
          <Link href="/delete-account" className="transition hover:text-foreground">Delete account</Link>
        </div>
        <p className="text-sm text-subtle">
          &copy; {new Date().getFullYear()} VibeBuild. More from{' '}
          <a href="https://kreativekoala.llc" className="underline transition hover:text-foreground">KreativeKoala</a>
        </p>
      </div>
      {/* Cloudflare Web Analytics, public pages only (same placement rule as the Gaugemint tag above). The footer is the last element of
          every public page, so this sits right before </body>. */}
      <CloudflareBeacon />
    </footer>
  );
}
