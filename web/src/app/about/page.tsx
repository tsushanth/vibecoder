import type { Metadata } from 'next';
import { canonicalUrl, openGraphFor } from '@/lib/seo';
import Link from 'next/link';
import { MarketingHeader, MarketingFooter } from '@/components/landing/MarketingChrome';

export const metadata: Metadata = {
  title: 'About VibeBuild - AI-Powered App Builder',
  description: 'VibeBuild is an AI-powered platform that lets anyone create web apps by describing what they want. Learn about our mission, technology, and team.',
  openGraph: openGraphFor('/about', 'About VibeBuild - AI-Powered App Builder', 'VibeBuild is an AI-powered platform that lets anyone create web apps by describing what they want. Learn about our mission, technology, and team.'),
  alternates: { canonical: canonicalUrl('/about') },
};

export default function AboutPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <MarketingHeader />

      <div className="max-w-3xl mx-auto px-6 py-12">
        <h1 className="font-display text-4xl font-bold mb-6">About VibeBuild</h1>

        <div className="space-y-8 text-muted leading-relaxed">
          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">Our Mission</h2>
            <p>
              VibeBuild exists to make app creation accessible to everyone. We believe that building software
              should be as natural as describing an idea to a colleague. Our AI-powered platform bridges the gap
              between imagination and implementation, enabling anyone — regardless of technical background — to
              bring their app ideas to life.
            </p>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">How It Works</h2>
            <p>
              You describe the app you want in plain language. The AI writes it as a working web app, and
              VibeBuild runs automated checks on the result, including opening it in a browser. When a check
              fails, the AI is asked to fix the problem before you see the app. You then try it in the live
              preview and ask for changes in the chat until it does what you want.
            </p>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">Our Community</h2>
            <p>
              VibeBuild is more than a tool — it's a community of creators. Our <Link href="/browse" className="text-accent-hover hover:underline">community gallery</Link> showcases
              apps built by users around the world. You can browse, try live demos, and fork any public
              project to make it your own. This open ecosystem means you're never starting from scratch — there's
              always inspiration and building blocks available.
            </p>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">Available Everywhere</h2>
            <p>
              VibeBuild is available on the web at <Link href="/" className="text-accent-hover hover:underline">vibebuild.cc</Link>,
              and as an Android app on Google Play. Build apps from your desk, your couch, or on the go — your
              projects sync between the web and the app. You can also export an app you built as an Android APK.
            </p>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">Contact Us</h2>
            <p>
              Have questions, feedback, or partnership inquiries? We'd love to hear from you.
              Reach us at <a href="mailto:support@vibebuild.cc" className="text-accent-hover hover:underline">support@vibebuild.cc</a>.
            </p>
          </section>
        </div>

        {/* CTA */}
        <div className="mt-12 text-center py-10 border-t border-border">
          <h2 className="font-display text-2xl font-bold mb-3">Ready to build something?</h2>
          <p className="text-muted mb-6">Turn your ideas into apps with AI.</p>
          <Link
            href="/signup"
            className="inline-block px-8 py-3.5 bg-accent hover:bg-accent-hover text-white font-semibold rounded-xl transition text-lg"
          >
            Get Started Free
          </Link>
        </div>
      </div>

      <MarketingFooter />
    </div>
  );
}
