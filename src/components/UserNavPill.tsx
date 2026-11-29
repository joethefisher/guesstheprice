"use client";

import { useEffect, useRef, useState } from "react";
import { signOut } from "next-auth/react";
import { useRouter } from "next/navigation";

interface Props {
  handle: string;
}

export function UserNavPill({ handle }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`Signed in as ${handle}. Open menu.`}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex items-center gap-2 pr-3 pl-1.5 py-1.5 rounded-[10px] bg-surface text-ink text-[13px] font-bold border-none cursor-pointer transition-transform duration-[80ms] active:translate-y-[2px]"
        style={{ boxShadow: "0 3px 0 var(--noon)" }}
      >
        <span aria-hidden="true" className="inline-flex items-center justify-center w-7 h-7 rounded-[6px] bg-ink text-sign-cream num text-[15px] flex-shrink-0">
          {handle.slice(0, 1).toUpperCase()}
        </span>
        <span>{handle}</span>
        <svg
          width={13}
          height={13}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute top-[calc(100%+8px)] right-0 min-w-[180px] bg-surface rounded-[10px] overflow-hidden z-[100]"
          style={{ boxShadow: "var(--shadow-noon), inset 0 0 0 1px var(--rule)" }}
        >
          <div className="px-3.5 py-2.5 border-b border-rule">
            <p className="m-0 text-sm text-muted font-medium">
              Signed in as
            </p>
            <p className="mt-0.5 mb-0 text-sm font-bold text-ink">
              @{handle}
            </p>
          </div>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              router.push("/profile");
            }}
            className="w-full px-3.5 py-2.5 bg-transparent hover:bg-sky border-none text-left text-sm text-ink cursor-pointer font-medium"
          >
            My profile
          </button>
          <button
            role="menuitem"
            onClick={() => signOut({ callbackUrl: "/" })}
            className="w-full px-3.5 py-2.5 bg-transparent hover:bg-sky border-none text-left text-sm text-ink cursor-pointer font-medium border-t border-rule"
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
