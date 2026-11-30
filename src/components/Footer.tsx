import Link from "next/link";
import Image from "next/image";

// Footer renders via the root layout on every route except the game itself
// (/play and /play/summary, see FooterGate). Two jobs:
// 1. Surface a stable navigation surface for users on any page.
// 2. Spread internal-link equity from the homepage (which gets most inbound
//    crawl + traffic) to deeper pages — about, FAQ, methodology, etc.
//    Search engines weight internal links from the homepage heavily, so a
//    persistent footer link is one of the cheapest SEO wins for content pages.
export function Footer() {
  return (
    <footer className="site-footer bg-surface py-10 text-muted text-sm font-medium">
      <div className="mx-auto max-w-3xl px-6 grid grid-cols-2 sm:grid-cols-4 gap-8">
        <div className="col-span-2 sm:col-span-1">
          <Link href="/" aria-label="Guess the Price home" className="inline-block">
            <Image src="/brand/logo.svg" alt="Guess the Price" width={112} height={80} style={{ width: 112, height: 80 }} />
          </Link>
        </div>
        <div>
          <div className="text-ink font-extrabold text-[15px] mb-3">Play</div>
          <ul className="space-y-1.5">
            <li>
              <Link href="/" className="hover:text-ink hover:underline underline-offset-4">
                Home
              </Link>
            </li>
            <li>
              <Link href="/play" className="hover:text-ink hover:underline underline-offset-4">
                Play
              </Link>
            </li>
            <li>
              <Link href="/daily" className="hover:text-ink hover:underline underline-offset-4">
                Daily
              </Link>
            </li>
            <li>
              <Link href="/leaderboard" className="hover:text-ink hover:underline underline-offset-4">
                Leaderboard
              </Link>
            </li>
            <li>
              <Link href="/cities" className="hover:text-ink hover:underline underline-offset-4">
                Cities
              </Link>
            </li>
          </ul>
        </div>

        <div>
          <div className="text-ink font-extrabold text-[15px] mb-3">Learn</div>
          <ul className="space-y-1.5">
            <li>
              <Link href="/about" className="hover:text-ink hover:underline underline-offset-4">
                About
              </Link>
            </li>
            <li>
              <Link href="/how-it-works" className="hover:text-ink hover:underline underline-offset-4">
                How it works
              </Link>
            </li>
            <li>
              <Link href="/methodology" className="hover:text-ink hover:underline underline-offset-4">
                Methodology
              </Link>
            </li>
            <li>
              <Link href="/faq" className="hover:text-ink hover:underline underline-offset-4">
                FAQ
              </Link>
            </li>
          </ul>
        </div>

        <div>
          <div className="text-ink font-extrabold text-[15px] mb-3">Account</div>
          <ul className="space-y-1.5">
            <li>
              <Link href="/auth/signin" className="hover:text-ink hover:underline underline-offset-4">
                Sign in
              </Link>
            </li>
            <li>
              <Link href="/auth/signup" className="hover:text-ink hover:underline underline-offset-4">
                Sign up
              </Link>
            </li>
            <li>
              <Link href="/profile" className="hover:text-ink hover:underline underline-offset-4">
                Profile
              </Link>
            </li>
          </ul>
        </div>
      </div>
      <div className="mx-auto max-w-3xl px-6 mt-8 text-muted text-xs">
        &copy; {new Date().getFullYear()} Guess the Price. Listings sourced from public Realtor.com data.
      </div>
    </footer>
  );
}
