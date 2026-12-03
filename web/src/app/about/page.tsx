import type { Metadata } from 'next';
import Link from 'next/link';
import { MarketingHeader, MarketingFooter } from '@/components/landing/MarketingChrome';

export const metadata: Metadata = {
  title: 'About VibeBuild - AI-Powered App Builder',
  description: 'VibeBuild is an AI-powered platform that lets anyone create web apps by describing what they want. Learn about our mission and how it works.',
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
              You describe the app you want. An AI model writes it as a self-contained web app (HTML, CSS and
              JavaScript), and VibeBuild then checks the result before showing it to you:
            </p>
            <ol className="list-decimal pl-6 mt-3 space-y-2">
              <li><strong className="text-foreground">Generate</strong> — the AI writes the whole app from your description in one generation pass</li>
              <li><strong className="text-foreground">Check</strong> — the code is checked for errors, VibeBuild tries to run the app in a test browser, and the files are scanned for hard-coded secrets</li>
              <li><strong className="text-foreground">Repair</strong> — if a check fails, the AI gets a repair pass</li>
            </ol>
            <p className="mt-3">
              Then you preview the app, ask for changes in the chat, and publish it to a link when you are happy with it.
            </p>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">Our Community</h2>
            <p>
              VibeBuild is more than a tool — it's a community of creators. Our <Link href="/browse" className="text-accent-hover hover:underline">community gallery</Link> shows
              apps that users chose to list. You can browse, try live demos, and fork any public
              project to make it your own. This open ecosystem means you're never starting from scratch — there's
              always inspiration and building blocks available.
            </p>
          </section>

          <section>
            <h2 className="font-display text-2xl font-semibold text-foreground mb-3">Available Everywhere</h2>
            <p>
              VibeBuild works in your browser at <Link href="/" className="text-accent-hover hover:underline">vibebuild.cc</Link>
              and as an Android app on Google Play. Your projects belong to your account, so you see the same
              projects when you sign in on the web and in the Android app.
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
          <p className="text-muted mb-6">Describe an app and see it built.</p>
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
