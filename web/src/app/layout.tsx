import type { Metadata } from "next";
import { Geist_Mono, Instrument_Sans, Bricolage_Grotesque } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { AuthProvider } from "@/components/auth/AuthProvider";
import "./globals.css";
import WebFailureReporter from '@/components/WebFailureReporter'
import { SITE_URL, HOME_TITLE, HOME_DESCRIPTION } from '@/lib/seo';

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Body and interface text.
const instrumentSans = Instrument_Sans({
  variable: "--font-instrument",
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500", "600", "700"],
});

// Headlines, plan prices and app names.
const bricolage = Bricolage_Grotesque({
  variable: "--font-bricolage",
  subsets: ["latin", "latin-ext"],
  weight: ["500", "600", "700", "800"],
});

// No canonical here: a layout canonical would be inherited by every page without its own. Each indexable page sets its own.
// The title and description below are the home page's (and the fallback for pages without their own), written around "AI app builder".
// The share image is app/opengraph-image.tsx (1200x630), used by every page that does not name its own.
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: HOME_TITLE,
  description: HOME_DESCRIPTION,
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    siteName: "VibeBuild",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  const messages = await getMessages();

  return (
    <html lang={locale} className="dark">
      <body
        className={`${geistMono.variable} ${instrumentSans.variable} ${bricolage.variable} antialiased bg-background text-foreground`}
      >
        <WebFailureReporter />
        <NextIntlClientProvider messages={messages}>
          <AuthProvider>{children}</AuthProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
