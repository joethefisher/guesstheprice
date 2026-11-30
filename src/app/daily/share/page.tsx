import { type Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import { parseSharePayloadServer } from "@/lib/daily/service";
import { accuracyShareEmoji, accuracyShareTone, SHARE_COLOR_NIGHT } from "@/lib/share-grid";

interface Props {
  searchParams: Promise<{ v?: string }>;
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const { v } = await searchParams;
  const payload = v ? parseSharePayloadServer(v) : null;
  if (!payload) {
    return { title: "Daily result | Guess the Price" };
  }
  const recent = payload.h.slice(-7);
  // Same squares as the copied text: played days only, share-grid colours.
  const emojiRow = recent.filter((v): v is number => v != null).map(accuracyShareEmoji).join("");
  return {
    title: `Guess the Price #${payload.n}: ${payload.a}% · ${payload.c}, ${payload.t}`,
    description: `${emojiRow} · ${payload.s} day streak. Can you beat it?`,
    openGraph: {
      title: `Guess the Price #${payload.n}: ${payload.a}% accurate`,
      description: `${emojiRow} · Can you guess the price of a home in ${payload.c}, ${payload.t}?`,
    },
    twitter: {
      card: "summary",
      title: `Guess the Price #${payload.n}: ${payload.a}%`,
      description: `${emojiRow} · Can you do better?`,
    },
  };
}

export default async function DailySharePage({ searchParams }: Props) {
  const { v } = await searchParams;
  const payload = v ? parseSharePayloadServer(v) : null;

  if (!payload) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-5 bg-sky px-6 text-center">
        <h2 className="display m-0 text-2xl text-ink">
          This link has expired.
        </h2>
        <p className="text-ink-mute text-base m-0">
          Daily results are only shareable for a limited time.
        </p>
        <Link href="/daily" className="btn btn-primary text-base">
          Play today&apos;s house
        </Link>
      </div>
    );
  }

  const recent = payload.h.slice(-7);
  const date = new Date(payload.d + "T12:00:00Z").toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  // B3 share squares: yellow bullseye, green close, slate miss.
  function accuracyColor(v: number): string {
    return SHARE_COLOR_NIGHT[accuracyShareTone(v)];
  }

  return (
    <div className="night min-h-screen flex flex-col items-center justify-center py-10 px-5" style={{ background: "var(--night)", color: "var(--night-ink)" }}>
      <Image src="/brand/logo.svg" alt="Guess the Price" width={132} height={95} style={{ width: 132, height: 95 }} priority />
      <div className="mt-6 w-full max-w-narrow overflow-hidden rounded-[10px]" style={{ background: "var(--night-surface)" }}>
        <div className="flex items-center justify-between px-5 pt-5 pb-4" style={{ borderBottom: "1px solid var(--night-hairline)" }}>
          <div>
            <div className="text-xs font-semibold text-night-muted mb-1">
              Daily <span className="num text-[14px]">{payload.n}</span>, {date}
            </div>
            <div className="text-[15px] font-bold text-night-ink">
              {payload.c}, {payload.t}
            </div>
          </div>
          <div className="num text-[48px] leading-none text-night-ink">
            {payload.a}<span className="text-[24px] text-night-muted">%</span>
          </div>
        </div>

        <div className="px-5 pt-4 pb-4">
          <div className="text-xs font-semibold text-night-muted mb-2.5">Last 7 days</div>
          <div className="flex gap-[5px]">
            {recent.map((v, i) => {
              const isToday = i === recent.length - 1;
              return (
                <div
                  key={i}
                  className="flex-1 h-9 rounded-[3px]"
                  style={{ background: v == null ? "var(--night)" : accuracyColor(v), boxShadow: isToday ? "0 0 0 2px var(--bulb-lit)" : "none" }}
                  title={v == null ? "Missed" : `${v}%`}
                />
              );
            })}
          </div>
          <div className="mt-2.5 text-sm font-semibold text-night-muted text-right">
            <span className="num text-[16px] text-night-ink">{payload.s}</span> day streak
          </div>
        </div>

        <div className="px-5 pb-5 flex flex-col gap-2.5">
          <Link href="/daily" className="btn btn-night-primary">
            Play today&apos;s house
          </Link>
          <div className="text-center text-sm font-medium text-night-muted">
            Can you get closer to the real price?
          </div>
        </div>
      </div>
    </div>
  );
}
