import type { MetadataRoute } from "next";

// Web App Manifest: declares Guess the Price as a PWA so visitors can "Add to
// Home Screen" on iOS/Android. Daily mode pairs especially well with
// home-screen install (one round per day, streak mechanics, low friction).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Guess the Price",
    short_name: "Guess the Price",
    description:
      "Real homes. Real prices. How close can you get? A real-estate price guessing game.",
    start_url: "/",
    display: "standalone",
    background_color: "#E4F1FB",
    theme_color: "#E4F1FB",
    orientation: "portrait",
    categories: ["games", "entertainment", "lifestyle"],
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/brand/app-icon.svg",
        sizes: "512x512",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
}
