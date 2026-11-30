import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { normalizeCode } from "@/lib/open-house/codes";
import { openHouseDeps } from "@/lib/open-house/deps";
import { openHousePageOn } from "@/lib/open-house/page-flag";
import OpenHouseClient, { type JoinPreview } from "./OpenHouseClient";

export const dynamic = "force-dynamic";

/** Metadata only when the flag is on: a dark 404 carries nothing that names Open House. */
export async function generateMetadata(): Promise<Metadata> {
  if (!(await openHousePageOn())) return {};
  return {
    title: "Open House — Guess the Housing Price",
    description: "Guess the price of the same houses as your friends, at the same time.",
    robots: { index: false, follow: false },
  };
}

/**
 * /join/[code] (spec §3, §8): dark unless FEATURE_OPEN_HOUSE is on (404 otherwise).
 * Looks the invite code up (read-only) so an unknown or ended open house shows the join error
 * without a socket; everything live happens in OpenHouseClient over the worker's socket.
 */
export default async function JoinPage({ params }: { params: Promise<{ code: string }> }) {
  if (!(await openHousePageOn())) notFound();
  const raw = decodeURIComponent((await params).code);
  const code = normalizeCode(raw);
  if (code && code !== raw) redirect(`/join/${code}`);

  let preview: JoinPreview = { status: "not_found", hostName: null };
  let signedIn = false;
  let username: string | null = null;
  if (code) {
    const { repo, now } = openHouseDeps();
    const [oh, session] = await Promise.all([repo.findOpenHouse(code), auth()]);
    const userId = session?.user?.id ?? null;
    signedIn = !!userId;
    if (oh) {
      const ended = oh.status === "expired" || oh.expiresAt.getTime() <= now();
      const hostName = !ended && oh.createdByUserId ? await repo.username(oh.createdByUserId) : null;
      preview = { status: ended ? "ended" : "ok", hostName };
    }
    if (userId && preview.status === "ok") username = await repo.username(userId);
  }

  return <OpenHouseClient code={code ?? raw.slice(0, 12).toUpperCase()} preview={preview} signedIn={signedIn} username={username} />;
}
