import { ImageResponse } from "next/og";
import { LOGO_DATA_URI } from "@/lib/brand-logo-data";

export const runtime = "edge";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// B3 share/OG card: daylight sky, the logo, the hook, and the FOR SALE sign
// with SOLD slapped across it, standing in a lawn band.
export default function OgImage() {
  const cells = "$???,???".split("");
  return new ImageResponse(
    (
      <div
        style={{
          width: 1200,
          height: 630,
          background: "#E4F1FB",
          display: "flex",
          position: "relative",
          padding: "64px 72px",
        }}
      >
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 70, background: "#58B368", display: "flex" }} />
        <div style={{ display: "flex", flexDirection: "column", width: 560 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={LOGO_DATA_URI} width={250} height={180} alt="" />
          <div style={{ marginTop: 28, fontSize: 64, lineHeight: 1.05, fontWeight: 800, color: "#16181D", letterSpacing: -1 }}>
            Think you know what houses cost?
          </div>
          <div style={{ marginTop: 18, fontSize: 28, color: "#4F5B67" }}>Real homes. Real prices. guesstheprice.ai</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", marginLeft: 40, marginTop: 70 }}>
          <div style={{ width: 470, height: 12, background: "#FFFFFF", display: "flex" }} />
          <div style={{ display: "flex", position: "relative", marginTop: 16, marginLeft: 30, background: "#D7263D", border: "4px solid #8E1424", borderRadius: 8, padding: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", border: "3px solid #FFF4DC", borderRadius: 4, padding: "12px 22px 20px" }}>
              <div style={{ fontSize: 44, fontWeight: 800, color: "#FFF4DC", letterSpacing: 1 }}>FOR SALE</div>
              <div style={{ display: "flex", marginTop: 12, background: "#16181D", padding: 8, borderRadius: 5 }}>
                {cells.map((c, i) => (
                  <div
                    key={i}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: c === "," ? 18 : c === "$" ? 28 : 38,
                      height: 62,
                      marginLeft: i ? 3 : 0,
                      background: "#23262D",
                      borderRadius: 4,
                      color: "#FFF4DC",
                      fontSize: 46,
                      fontWeight: 800,
                    }}
                  >
                    {c}
                  </div>
                ))}
              </div>
            </div>
            <div
              style={{
                position: "absolute",
                left: -16,
                top: 8,
                display: "flex",
                background: "#FFCE1F",
                border: "3px solid #8E1424",
                borderRadius: 4,
                padding: "2px 22px",
                fontSize: 48,
                fontWeight: 900,
                color: "#8E1424",
                transform: "rotate(-9deg)",
              }}
            >
              SOLD
            </div>
          </div>
          <div style={{ position: "absolute", left: 0, top: 0, width: 14, height: 500, background: "#FFFFFF", display: "flex" }} />
        </div>
      </div>
    ),
    { ...size }
  );
}
