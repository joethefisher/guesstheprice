import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { openHouseDeps } from "@/lib/open-house/deps";
import { openHousePageOn } from "@/lib/open-house/page-flag";
import HostClient from "./HostClient";

export const dynamic = "force-dynamic";

/** Metadata only when the flag is on: a dark 404 carries nothing that names Open House. */
export async function generateMetadata(): Promise<Metadata> {
  if (!(await openHousePageOn())) return {};
  return {
    title: "Host an open house — Guess the Housing Price",
    description: "Guess the price of the same houses as your friends, at the same time.",
    robots: { index: false, follow: false },
  };
}

/** /open-house (spec §3, §8): host a new open house. Dark unless FEATURE_OPEN_HOUSE is on (404). */
export default async function OpenHousePage() {
  if (!(await openHousePageOn())) notFound();
  const session = await auth();
  const userId = session?.user?.id ?? null;
  const username = userId ? await openHouseDeps().repo.username(userId) : null;
  return <HostClient username={username} />;
}
