import type { Metadata } from 'next';
import { canonicalUrl } from '@/lib/seo';
import { MarketingHeader, MarketingFooter } from '@/components/landing/MarketingChrome';
import { ALL_FREE } from '@/lib/pricing';
import { posthogPrivacy } from '@/lib/posthogPrivacy';

export const metadata: Metadata = {
  title: 'Privacy Policy - VibeBuild',
  description: 'VibeBuild privacy policy. Learn how we collect, use, and protect your personal information.',
  alternates: { canonical: canonicalUrl('/privacy') },
};

export default function PrivacyPage() {
  // Present only in a build where PostHog is switched on (NEXT_PUBLIC_POSTHOG_KEY set); see lib/posthogPrivacy.ts.
  const posthog = posthogPrivacy(process.env.NEXT_PUBLIC_POSTHOG_KEY);
  return (
    <div className="min-h-screen bg-background text-foreground">
      <MarketingHeader />

      <div className="max-w-3xl mx-auto px-6 py-12">
        <h1 className="font-display text-4xl font-bold mb-2">Privacy Policy</h1>
        <p className="text-sm text-subtle mb-10">Last updated: January 1, 2027</p>

        <div className="space-y-8 text-muted leading-relaxed text-sm">
          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">1. Introduction</h2>
            <p>
              KreativeKoalaSolutions LLC ("we", "us", "our") operates VibeBuild. This Privacy Policy explains
              how we collect, use, and protect your personal information when you use our platform at vibebuild.cc
              and our mobile applications.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">2. Information We Collect</h2>
            <h3 className="text-base font-semibold text-foreground mt-4 mb-2">Account Information</h3>
            <p>When you create an account, we collect your name, email address, and authentication credentials (or OAuth tokens if you sign in with Google).</p>

            <h3 className="text-base font-semibold text-foreground mt-4 mb-2">Usage Data</h3>
            <p>We collect information about how you use the Service, including app generation prompts, project metadata, and feature usage patterns. This helps us improve the AI pipeline and user experience.</p>

            <p className="mt-2">We keep first-party usage events (for example sign-ups, when a build starts and whether it succeeded, publishes, error and limit codes, whether an app preview loaded or failed to load (only the kind of failure, never the address), which Account options you used, and your answer if you choose to answer a one-question survey) to run and improve the service. These events do not include the text of your prompts.</p>

            <h3 className="text-base font-semibold text-foreground mt-4 mb-2">Device Information</h3>
            <p>We collect standard technical information such as browser type, operating system, device type, and IP address for analytics and security purposes.</p>
            <p className="mt-2">Error reports include a random account identifier, so that we can find and help you if something keeps failing. They never include your name or email.</p>

            <h3 className="text-base font-semibold text-foreground mt-4 mb-2">Voice Input (Android app)</h3>
            <p>If you tap the microphone button to dictate a prompt, the app hands over to your phone&apos;s speech recognition service (Google&apos;s on most phones). That service uses the microphone, asks for its permission if it needs to, and turns your speech into text under its own terms. The VibeBuild app does not record audio itself. We receive only the text you then submit, not an audio recording.</p>

            <h3 className="text-base font-semibold text-foreground mt-4 mb-2">Attached Pictures</h3>
            <p>When you start a new app you can attach a reference picture. The file is uploaded as it is, including any information your camera or phone saved in it, such as when and where a photo was taken. It goes to our server (hosted by Fly.io) and on to our build server (hosted by Hetzner), which sends it to an AI model as described under Data Sharing. Before it is sent through OpenRouter we remove camera information, including location, from JPEG, PNG and WebP pictures; GIF pictures are sent as they are. HEIC pictures and pictures over 15 MB are uploaded but not sent through OpenRouter. We do not save the picture in our database or add it to your app&apos;s files. Text and details visible in the picture can still appear in the app that is built, and anyone who can open the app can see them.</p>

            <h3 className="text-base font-semibold text-foreground mt-4 mb-2">Content Reports</h3>
            <p>You can report an app made with VibeBuild, including its AI-made text, code and pictures, if you think it is harmful: in the Android app from the preview, your project page and Browse, and on the website from the preview and Browse. We store each report so that we can review the content: the app it is about, the reason you chose, the note you write if you add one, whether it came from the app or the website, the time, and, if you are signed in, your account ID. We use your IP address only to limit how many reports can be sent; it is not stored with the report. We do not tell the app&apos;s maker who reported it. A report is deleted when the reported app is deleted or when you delete your account. Do not put personal information in the note.</p>

            <h3 className="text-base font-semibold text-foreground mt-4 mb-2">Advertising Identifier and Attribution (mobile apps)</h3>
            <p>The Android app includes analytics and attribution software from Google (Firebase Analytics), Meta (Facebook SDK) and TikTok (TikTok Business SDK). They receive app-install and in-app events, for example sign-up and purchase events, together with device identifiers such as the Android advertising ID, so that we can measure which ads and links lead to installs. The app declares the advertising ID permission. You can reset or delete your advertising ID, or opt out of ads personalization, in Android Settings under Google, then Ads. The VibeBuild website does not run advertising trackers. Its public pages (home, about, FAQ, blog, use cases, browse, terms, privacy, SMS and delete-account, the app-from-a-screenshot page, and the Telegram start page) use Gaugemint, our own visit counter at guagemint.com. It sets no cookies and does not store your IP address. It records the page you viewed, the page you came from and any campaign tags in the link, how far you scrolled and how long you stayed, the language of your browser (the language code only, for example &quot;pt&quot;) and of the site, and whether you pressed the button that opens our Telegram bot. It uses your IP address and browser details to work out your approximate location (country, region, city), browser, operating system and type of device, and to make an identifier that changes every day; the IP address itself is not stored. Visit records are kept for 90 days. It counts only the pages listed here, not your apps, projects or account screens, and it does nothing if your browser sends Do Not Track or Global Privacy Control.</p>

            {posthog && (
              <>
                <h3 className="text-base font-semibold text-foreground mt-4 mb-2">{posthog.heading}</h3>
                <p>{posthog.text}</p>
              </>
            )}

            <h3 className="text-base font-semibold text-foreground mt-4 mb-2">Payment Information</h3>
            <p>Payment processing is handled by third-party providers (Google Play Store or Stripe). We do not store your credit card information directly.</p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">3. How We Use Your Information</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>To provide and operate the Service</li>
              <li>To process your app generation requests</li>
              <li>{ALL_FREE ? 'To manage your account' : 'To manage your account and subscriptions'}</li>
              <li>To improve the app and the quality of the apps it generates</li>
              <li>To communicate important updates and changes</li>
              <li>To detect and prevent fraud or abuse, and to review content that people report</li>
              <li>To comply with legal obligations</li>
            </ul>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">4. Data Sharing</h2>
            <p>We do not sell your personal information. We may share data with:</p>
            <ul className="list-disc pl-6 mt-2 space-y-1">
              <li><strong className="text-foreground">Service providers</strong> — hosting (Fly.io, and Hetzner for our build server), database and file storage (Supabase), a private copy of each app&apos;s code (GitHub), crash and error reports (a service we run on Cloudflare), sign-in and push notifications (Google, Firebase), purchase management (RevenueCat), email delivery for apps made with VibeBuild (Resend), and analytics and attribution partners (Google Firebase Analytics, Meta, TikTok) that help us operate the Service</li>
              <li><strong className="text-foreground">AI providers</strong> — your prompts and messages, a reference picture if you attach one to a new app, and, when you edit an app, its files are sent to AI model providers to build your app or to answer you. Our build server sends them through OpenRouter to models from OpenAI, Moonshot AI and DeepSeek. OpenRouter passes each request to a company that hosts the model: the model&apos;s maker or another company, such as a cloud provider. Some of these companies are based outside the United States, including in China. An attached picture is sent through OpenRouter only to the OpenAI model or, if that attempt fails, the Moonshot AI model. Our build server can also run builds with Anthropic (Claude), which then receives the prompt and any picture as you attached it. A short &quot;plan&quot; request, which contains your prompt but not the picture, goes to Anthropic. These providers process your text and pictures under their own terms, and we have not verified how long they keep them. We try to remove passwords and API keys that you paste into a prompt before it is sent on, but this only catches common formats and does nothing to what is shown in a picture, so do not put personal information or secrets in prompts or pictures. If you attach a document when starting a build, its text is sent to our AI provider to build your app or slides and is not stored. When you build a dashboard from a spreadsheet, the file&apos;s rows are stored with your dashboard; only the column names, their types, summary figures (such as totals and the most common values) and the first five rows are sent to our AI provider to design the charts. If you download your app for Google Play, the package name you choose is stored with your project; the upload key and its password are used only to make that download and are never stored.</li>
              <li><strong className="text-foreground">AI-made pictures</strong> — when a new app you ask for calls for pictures, such as a header picture or product photos, the AI model that builds your app writes a short description of each picture from your request. Our build server sends each description, without the rest of your request, your account details or your app&apos;s files, through OpenRouter to an image model from Black Forest Labs or, if that attempt fails, Recraft, which makes the picture. These companies process the descriptions under their own terms, and we have not verified how long they keep them. Descriptions that ask for real people, children, brands or harmful content are not sent. At most 3 pictures are made for a new app. They are added to your app&apos;s files and stored and deleted with your project like the rest of the app, and anyone who can open the app can see them</li>
              <li><strong className="text-foreground">Legal requirements</strong> — when required by law, court order, or governmental authority</li>
            </ul>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">Apps made with VibeBuild</h2>
            <p>
              People who make apps with VibeBuild can add sign-in, saved data, file uploads, emails, payments, AI features and connections to other online services to them. If you use such an app and sign in, we store your email address, your sign-in session and what you save or upload in that app, using our database and file storage providers (Supabase and Cloudflare) and servers hosted by Fly.io. We send sign-in links, sign-in codes and the app&apos;s messages to you through our email provider (Resend). We use your IP address to limit abuse. Text you send to an AI feature inside an app goes to AI model providers, through OpenRouter or directly to OpenAI. If an app lets you ask about a photo, you must be signed in to that app. The photo is made smaller in your browser and sent to our server, which removes camera information such as where and when it was taken, and sends it with your question to an AI model from OpenAI, through OpenRouter or directly to OpenAI, or, if that model is unavailable, through OpenRouter to a model from Anthropic (Claude). We do not store the photo, your question or the answer; we keep only counts, sizes and timings of these requests. When an app connects to another online service, what the app sends goes to that service. If you pay inside an app, Stripe handles the payment on the app maker&apos;s own account, and we keep a record of the order, which can include your email address. The person who made the app decides what it asks you for. In apps that collect messages or orders for their maker, the maker can read what you send and the email address you signed in with, and can export or delete it. To have your data from an app removed, email support@vibebuild.cc.
            </p>
            <p className="mt-3">
              When you open a published app, it counts your visit for the app&apos;s maker: it keeps a random identifier in your browser&apos;s storage for that app, and we store only a coded form of it that differs for every app, together with counts of page views and of the named actions the app chooses to count. When you open a link that its maker shared from VibeBuild, we also count which kind of share it came from (the share menu, a QR code, WhatsApp, Telegram or a copied link); the link marks this and is taken off the address bar when the app opens. We do not store your name, email address, IP address or browser details for this, and the counts are shown only to the person who made the app. Coded identifiers are deleted 90 days after your last visit.
            </p>
            <p className="mt-3">
              An Android app exported from VibeBuild (an APK file) makes a random identifier on your phone the first time you open it and sends it with the app&apos;s project number at most once a day, so its maker can see how many phones installed and opened it. We store only a coded form of that identifier that differs for every app, and daily counts. We do not store your name, email address, IP address or device details for this. Coded identifiers are deleted 180 days after the app was last opened.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">5. Public Projects</h2>
            <p>
              When you make a project public, its title, description, creator name, and generated app content
              are visible to all users in the community gallery. You can make projects private{ALL_FREE ? '' : ' (Pro plan)'} or
              delete them at any time.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">6. Data Retention</h2>
            <p>
              We retain your account data and projects as long as your account is active. You can delete your
              account in the app (Account, then Delete account) or on the website (Settings, then Delete account), or
              ask us by email; see <a href="/delete-account" className="text-accent-hover hover:underline">how to delete your account</a>.
              Deleting an account removes your profile, projects (including each app&apos;s preview screenshot), keys you added for your generated apps, chats and coin history, and takes your published sites offline. Records of your subscription and usage limits, and any thumbs-up or thumbs-down you gave, are kept until you ask us to remove them: email support@vibebuild.cc and we will do it within 30 days, except where retention is required by law. The private copy of an app&apos;s code may be kept after you delete the app or your account; email support@vibebuild.cc and we will delete it within 30 days. Data held by Google, Meta,
              TikTok and our other providers follows their own policies. Anonymous, aggregated data may be retained
              indefinitely for analytics purposes.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">7. Data Security</h2>
            <p>
              We implement industry-standard security measures to protect your data, including encryption in
              transit (TLS), encrypted storage at our database provider, and secure authentication. However, no method
              of electronic storage is 100% secure, and we cannot guarantee absolute security.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">8. Your Rights</h2>
            <p>Depending on your jurisdiction, you may have the right to:</p>
            <ul className="list-disc pl-6 mt-2 space-y-1">
              <li>Access your personal data</li>
              <li>Correct inaccurate data</li>
              <li>Delete your data</li>
              <li>Export your data</li>
              <li>Opt out of marketing communications</li>
              <li>Restrict certain processing activities</li>
            </ul>
            <p className="mt-2">To exercise these rights, contact us at support@vibebuild.cc.</p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">9. SMS / Text Messaging</h2>
            <p>
              If you text VibeBuild (or link a phone number to your account) we use that number and the messages you send
              only to run the text-message program: to reply to you, to send the progress and result of an app you asked us
              to build, and to answer support questions. We only text people who have texted us first and we do not send
              promotional messages. Your number is passed only to the messaging provider that delivers the texts; it is
              never sold or shared with third parties or affiliates for marketing or promotional purposes. Reply STOP to stop
              all messages, START to turn them back on, or HELP for help. To have your phone number and messages deleted,
              contact us at support@vibebuild.cc. See{' '}
              <a href="/sms" className="text-accent-hover hover:underline">vibebuild.cc/sms</a> for how the program works.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">10. Cookies</h2>
            <p>
              We use essential cookies for authentication and session management. We may use analytics cookies
              to understand how users interact with the Service. You can control cookie preferences through
              your browser settings.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">11. Children's Privacy</h2>
            <p>
              VibeBuild is not intended for children under 13. We do not knowingly collect personal information
              from children under 13. If you believe a child has provided us with personal information, please
              contact us.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">12. Changes to This Policy</h2>
            <p>
              We may update this Privacy Policy from time to time. We will notify you of material changes via
              email or in-app notification. Your continued use of the Service constitutes acceptance of the
              updated policy.
            </p>
          </section>

          <section>
            <h2 className="font-display text-xl font-semibold text-foreground mb-3">13. Contact Us</h2>
            <p>
              For privacy-related questions or concerns, contact us at{' '}
              <a href="mailto:support@vibebuild.cc" className="text-accent-hover hover:underline">support@vibebuild.cc</a>.
            </p>
          </section>
        </div>
      </div>

      <MarketingFooter />
    </div>
  );
}
