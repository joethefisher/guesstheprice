import Link from "next/link";
import { Logo } from "./brand/Logo";
import { UserMenu } from "./UserMenu";

/**
 * The standard site header for content pages: logo left, nav right. Same
 * pieces as the home header (full logo, ghost nav links, the sign-in
 * button), so a reader can always get back to the game.
 */
export function SiteHeader() {
  return (
    <header className="mx-auto flex max-w-[1080px] items-center justify-between px-4 pt-4 md:px-10 md:pt-6">
      <Link href="/" aria-label="Guess the Price home" className="block">
        <Logo width={96} className="md:hidden" />
        <Logo width={132} className="hidden md:block" />
      </Link>
      <nav className="flex items-center gap-1 md:gap-2" aria-label="Site">
        <Link href="/play" className="btn btn-ghost text-sm">
          Play
        </Link>
        <Link href="/daily" className="btn btn-ghost text-sm">
          Daily
        </Link>
        <Link href="/leaderboard" className="hidden md:inline-flex btn btn-ghost text-sm">
          Leaderboard
        </Link>
        <UserMenu />
      </nav>
    </header>
  );
}
