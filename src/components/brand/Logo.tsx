import Image from "next/image";

/**
 * The locked logo: the red house-shaped marquee sign reading GUESS THE PRICE.
 * Use as drawn (no recolouring, no stake). Full logo down to 96px wide;
 * below that use <HouseMark />.
 */
export function Logo({ width = 160, className = "", priority = false }: { width?: number; className?: string; priority?: boolean }) {
  const w = Math.max(96, width);
  const h = Math.round((w * 460) / 640);
  return (
    <Image
      src="/brand/logo.svg"
      alt="Guess the Price"
      width={w}
      height={h}
      priority={priority}
      className={className}
      style={{ width: w, height: h }}
    />
  );
}

/** The "$" house (favicon / app icon). The game header uses it at 28px. */
export function HouseMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <Image
      src="/brand/favicon.svg"
      alt="Guess the Price"
      width={size}
      height={size}
      className={className}
      style={{ width: size, height: size }}
    />
  );
}
