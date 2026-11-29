import Link from "next/link";
import { Logo, HouseMark } from "./brand/Logo";

/**
 * Brand mark link to home. `variant="logo"` (default) is the full marquee
 * house logo; `variant="mark"` is the 28px "$" house used in game headers so
 * the FOR SALE sign stays the only large red object on the game screen.
 */
export function Wordmark({ size = 20, variant = "logo" }: { size?: number; variant?: "logo" | "mark" }) {
  return (
    <Link href="/" className="inline-flex items-center" style={{ textDecoration: "none" }} aria-label="Guess the Price home">
      {variant === "mark" ? <HouseMark size={28} /> : <Logo width={Math.round(size * 5)} />}
    </Link>
  );
}
