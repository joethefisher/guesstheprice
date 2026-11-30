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

/** The bare "$" house: the favicon artwork without its dark app-icon tile,
 *  so it reads the same on sky and night. The game headers use it at 28px. */
export function HouseMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <Image
      src="/brand/house-mark.svg"
      alt="Guess the Price"
      width={size}
      height={size}
      className={className}
      style={{ width: size, height: size }}
    />
  );
}
