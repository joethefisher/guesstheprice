"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** Routes that are the game, not a web page: no site footer under them. */
const GAME_PATHS = new Set(["/play", "/play/summary"]);

export function isGamePath(pathname: string | null): boolean {
  if (!pathname) return false;
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return GAME_PATHS.has(p);
}

/**
 * Renders the site footer everywhere except the game routes (/play and
 * /play/summary). The footer stays a server component; this only decides
 * whether it is shown, and adds no DOM of its own (it must stay a direct
 * child of <body> for the agent-markdown export).
 */
export function FooterGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (isGamePath(pathname)) return null;
  return <>{children}</>;
}
