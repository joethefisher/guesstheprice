import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/SiteHeader";

export const metadata: Metadata = {
  title: "How it works | Guess the Price",
  description:
    "How to play Guess the Price: round structure, scoring, the result tiers, daily streak, and the difference between Daily and Practice modes.",
  alternates: { canonical: "/how-it-works" },
  openGraph: {
    title: "How Guess the Price works",
    description:
      "Round structure, scoring, the result tiers, and what makes a good guess.",
    url: "/how-it-works",
    type: "website",
  },
};

const articleSchema = {
  "@context": "https://schema.org",
  "@type": "Article",
  headline: "How Guess the Price works",
  description:
    "Round structure, scoring, result tiers, daily streak, practice mode.",
  url: "https://guesstheprice.ai/how-it-works",
  author: {
    "@type": "Person",
    name: "Joe Fisher",
    url: "https://joeking.ai",
  },
  publisher: {
    "@type": "Organization",
    name: "Guess the Price",
    url: "https://guesstheprice.ai",
  },
  datePublished: "2026-06-12",
  inLanguage: "en-US",
};

export default function HowItWorksPage() {
  return (
    <>
    <SiteHeader />
    <main className="mx-auto max-w-2xl px-6 pb-16 pt-8 md:pt-12">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(articleSchema) }}
      />
      <h1 className="display text-4xl text-ink mb-8">How it works</h1>

      <div className="space-y-8 text-ink text-base leading-relaxed">
        <section>
          <h2 className="display text-2xl text-ink mb-3">The round</h2>
          <p>
            You see photos of a real house plus its public facts: beds, baths,
            square footage, year built, lot size, and the neighborhood + city +
            state. What you do NOT see is the address or the price. Your job
            is to slide a guess between the floor and ceiling on the price
            slider and submit.
          </p>
        </section>

        <section>
          <h2 className="display text-2xl text-ink mb-3">Scoring</h2>
          <p>
            We compare your guess to the actual list price. Your score is 100
            minus how far off you were, in percent: a guess 12% off scores 88.
            Anything 100% off or more scores zero. After the reveal, a tier
            hangs under the sign, and the same tier colours your shared result:
          </p>
          <ul className="list-disc list-inside ml-2 mt-3 space-y-1 text-ink-soft">
            <li>
              <strong>Bullseye</strong>: within 2% of the price. You&apos;ve
              seen this market.
            </li>
            <li>
              <strong>Nailed it</strong>: within 5%.
            </li>
            <li>
              <strong>Close</strong>: within 15%. Right neighborhood, slightly
              off on a detail.
            </li>
            <li>
              <strong>Ballpark</strong>: within 30%.
            </li>
            <li>
              <strong>Way off</strong>: more than 30% away. Your model needs an
              update.
            </li>
          </ul>
        </section>

        <section>
          <h2 className="display text-2xl text-ink mb-3">Daily vs. Practice</h2>
          <p>
            <strong>Daily mode</strong> gives every player the same house. A
            new one drops at midnight Eastern. You get one guess, and
            consecutive days of play build a streak you can share as a row of
            coloured squares, one per day: yellow for a bullseye, green for
            close, and a plain square for a miss.
          </p>
          <p className="mt-3">
            <strong>Practice mode</strong> is unlimited rounds with no
            streak pressure. Useful for warming up before the daily round or
            just for grinding accuracy across more markets.
          </p>
        </section>

        <section>
          <h2 className="display text-2xl text-ink mb-3">Streaks</h2>
          <p>
            Play the daily round on consecutive days to build a streak. Miss a
            day and the streak resets. Streaks show up on your profile, the
            leaderboard&apos;s Streaks tab, and on shareable daily results.
          </p>
        </section>

        <section>
          <h2 className="display text-2xl text-ink mb-3">Save the homes you liked</h2>
          <p>
            Signed-in players can save any house they played to their saved
            list. Useful when you find a property you&apos;d genuinely want to
            see or share with someone.
          </p>
        </section>

        <p className="text-ink-mute text-sm mt-12">
          Ready?{" "}
          <Link
            href="/daily"
            className="text-ink underline underline-offset-2 hover:text-muted"
          >
            Play today&apos;s round
          </Link>{" "}
          or jump into{" "}
          <Link
            href="/play"
            className="text-ink underline underline-offset-2 hover:text-muted"
          >
            practice mode
          </Link>
          . More on{" "}
          <Link href="/methodology" className="underline">
            how the listings are sourced
          </Link>
          .
        </p>
      </div>
    </main>
    </>
  );
}
