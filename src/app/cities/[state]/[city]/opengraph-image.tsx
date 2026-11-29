import { ImageResponse } from "next/og";
import { LOGO_DATA_URI } from "@/lib/brand-logo-data";
import { resolveCityFromSlugs, getCityStats, formatPriceUsd } from "@/lib/city-data";

// Per-city OG image. Twitter/iMessage/Slack/LinkedIn share previews now
// show a custom card with the city's name + median price instead of the
// generic site-wide OG. Better click-through, better signal that the
// shared link is about THIS city specifically.

export const runtime = "nodejs"; // prisma + unstable_cache need Node runtime
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "Guess the Price: guess this city's home prices";

type Props = { params: Promise<{ state: string; city: string }> };

export default async function CityOgImage({ params }: Props) {
  const { state, city } = await params;
  const identity = resolveCityFromSlugs(state, city);
  if (!identity) {
    return new ImageResponse(<FallbackOg />, { ...size });
  }
  const stats = await getCityStats(identity.city, identity.state);
  const median = stats.medianPriceUsd ? formatPriceUsd(stats.medianPriceUsd) : null;

  return new ImageResponse(
    (
      <div
        style={{
          width: 1200,
          height: 630,
          background: "#E4F1FB",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          position: "relative",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        {/* Top row: brand mark + wordmark */}
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={LOGO_DATA_URI} width={120} height={86} alt="" />
          <div
            style={{
              fontSize: 28,
              color: "#16181D",
              letterSpacing: "-1px",
            }}
          >Guess the Price</div>
        </div>

        {/* Main copy block */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div
            style={{
              fontSize: 36,
              color: "#4F5B67",
              fontFamily: "system-ui, sans-serif",
              fontWeight: 400,
            }}
          >
            Guess home prices in
          </div>
          <div
            style={{
              fontSize: 112,
              color: "#16181D",
              fontWeight: 500,
              lineHeight: 1,
              letterSpacing: "-4px",
            }}
          >
            {identity.city}, {identity.state}
          </div>
          {median && (
            <div
              style={{
                fontSize: 28,
                color: "#12703F",
                fontFamily: "system-ui, sans-serif",
                fontWeight: 500,
                marginTop: 18,
              }}
            >
              Median list around {median}
            </div>
          )}
        </div>

        {/* Bottom row: CTA-ish line */}
        <div
          style={{
            fontSize: 22,
            color: "#4F5B67",
            fontFamily: "system-ui, sans-serif",
          }}
        >
          {stats.listingCount > 0
            ? `${stats.listingCount} real listings · guesstheprice.ai`
            : `Real homes coming soon · guesstheprice.ai`}
        </div>

        {/* Accent bar */}
        <div
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            width: 8,
            height: "100%",
            background: "#D7263D",
          }}
        />
      </div>
    ),
    { ...size },
  );
}

function FallbackOg() {
  return (
    <div
      style={{
        width: 1200,
        height: 630,
        background: "#E4F1FB",
        color: "#16181D",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 64,
        fontFamily: "system-ui, sans-serif",
      }}
    >Guess the Price</div>
  );
}
