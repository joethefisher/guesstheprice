import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/next";
import "./globals.css";
import { Providers } from "./providers";
import { Footer } from "@/components/Footer";
import { FooterGate } from "@/components/FooterGate";

// Viewport-level PWA hints. theme-color drives the address-bar tint on
// mobile (Chrome / Safari); paired with manifest.ts which declares the
// PWA shell. Guess the Price is mobile-first; Daily mode pairs perfectly with
// Add-to-Home-Screen.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#E4F1FB" },
    { media: "(prefers-color-scheme: dark)", color: "#E4F1FB" },
  ],
  // B3 does not follow the system dark-mode setting in v1: freeplay is day,
  // only the daily is night (set by that page itself).
  colorScheme: "light",
  width: "device-width",
  initialScale: 1,
  // viewportFit=cover lets env(safe-area-inset-*) report real notch /
  // home-indicator insets on iPhones. Without this the insets return 0
  // and pinned top/bottom bars disappear behind the notch or home bar.
  viewportFit: "cover",
  // Don't lock maximum-scale — WCAG 2.2 1.4.4 requires users can zoom.
  // iOS field-focus zoom is suppressed via input font-size:16px (globals.css).
};

// Fonts are self-hosted (src/app/fonts/, latin subset, SIL OFL 1.1;
// Montserrat latin-ext lives in public/fonts/, declared in globals.css)
// rather than loaded via next/font/google: the Google variant downloads the
// files from fonts.gstatic.com on every build, and a flaky fetch there failed
// a production deploy (58d431b, 2026-11-15). Same upstream files Google
// serves, instanced to the weights/widths B3 uses.
// Words: Montserrat (variable wght 500-900).
const montserrat = localFont({
  src: [{ path: "./fonts/montserrat-latin.woff2", weight: "500 900", style: "normal" }],
  variable: "--font-words",
  display: "swap",
  fallback: ["Montserrat Ext", "system-ui", "sans-serif"],
});

// Numbers: Archivo (variable wght 600-900, wdth 62-100). Set condensed via
// font-variation-settings "wdth" 62 (the .tnum / .num / .flap-cell classes).
const archivo = localFont({
  src: [{ path: "./fonts/archivo-latin.woff2", weight: "600 900", style: "normal" }],
  variable: "--font-numbers",
  display: "swap",
  declarations: [{ prop: "font-stretch", value: "62% 100%" }],
  adjustFontFallback: false,
  fallback: ["system-ui", "sans-serif"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://guesstheprice.ai"),
  title: "Guess the Housing Price!",
  description:
    "Real homes. Real prices. How close can you get? A real-estate guessing game.",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: "Guess the Housing Price!",
    description: "Guess the price of real homes. It's harder than you think.",
    type: "website",
    url: "/",
    siteName: "Guess the Price",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: "Guess the Housing Price!" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Guess the Housing Price!",
    description: "Guess the price of real homes. It's harder than you think.",
  },
};

// schema.org WebSite — Google uses this for sitelinks search box eligibility
// and brand-name disambiguation. Lives in the root layout so every page ships
// it. Search-action target points at /play because there is no /search route;
// pointing at a 404 would be worse than no SearchAction at all.
const websiteSchema = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Guess the Price",
  alternateName: "Guess the Housing Price",
  url: "https://guesstheprice.ai",
  description:
    "Real homes. Real prices. How close can you get? A real-estate price guessing game.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${montserrat.variable} ${archivo.variable}`}>
      <body className="min-h-screen bg-sky text-ink">
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: JSON.stringify(websiteSchema) }}
          />
          <Providers>
            {children}
            <FooterGate>
              <Footer />
            </FooterGate>
          </Providers>
          {/* Vercel Analytics — page views, referrers, country/browser.
              Zero-config on Vercel deploys (it auto-detects the project).
              Custom events via `track()` from "@vercel/analytics". */}
          <Analytics />
          {/* Speed Insights — Core Web Vitals (LCP, INP, CLS) measured
              from real user devices in the field. Vercel dashboard. */}
          <SpeedInsights />
        </body>
    </html>
  );
}
