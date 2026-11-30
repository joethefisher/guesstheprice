"use client";

import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { UserNavPill } from "./UserNavPill";

interface Props {
  // Kept for backwards-compat with existing call sites. Signed-in trigger is
  // now a solid ink pill that reads on any background, so variant is unused;
  // the signed-out CTA is always the brand primary button.
  variant?: "dark" | "light";
}

const SIGN_IN_STYLE = { minHeight: 40, padding: "8px 14px", fontSize: 13 } as const;

export function UserMenu(_props: Props = {}) {
  const { data: session, status } = useSession();
  const router = useRouter();

  // While the session loads, hold the signed-out button's exact width (an
  // invisible copy), so "Sign in" landing late doesn't push the nav sideways.
  if (status === "loading") {
    return (
      <span className="btn btn-secondary invisible" style={SIGN_IN_STYLE} aria-hidden="true">
        Sign in
      </span>
    );
  }

  if (!session) {
    return (
      <button
        className="btn btn-secondary"
        style={SIGN_IN_STYLE}
        onClick={() => router.push("/auth/signin")}
      >
        Sign in
      </button>
    );
  }

  const handle = session.user.name ?? "Account";
  return <UserNavPill handle={handle} />;
}
