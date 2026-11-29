/** @type {import('tailwindcss').Config} */
// Guess the Price design tokens: Direction B3 "For Sale -> Sold"
// (design/inspiration/direction-b3.md, token sketch). Mirrored as CSS custom
// properties in src/app/globals.css.
//
// The legacy colour names (paper, cream, accent, moss, flag, ...) are kept as
// aliases onto the B3 palette so every page renders in the new brand even
// where a component has not been individually restyled. New code should use
// the B3 names (sky, surface, ink, muted, sign-*, flap-*, night-*).
module.exports = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  future: {
    // Gate `hover:*` behind `@media (hover: hover)` so touch devices don't
    // get stuck in a "hover" state after a tap.
    hoverOnlyWhenSupported: true,
  },
  theme: {
    extend: {
      colors: {
        // Day (primary)
        sky: "#E4F1FB",
        surface: "#FFFFFF",
        ink: "#16181D",
        muted: "#4F5B67",
        hairline: "#8FA6B8",
        noon: "#B9CCDA",
        lawn: "#58B368",
        hit: "#12703F",
        miss: "#5B6472",
        "red-text": "#8E1424",
        // The sign (locked, from the logo)
        sign: {
          red: "#D7263D",
          rail: "#8E1424",
          cream: "#FFF4DC",
          sold: "#FFCE1F",
        },
        flap: {
          recess: "#16181D",
          cell: "#23262D",
          top: "#343842",
          bottom: "#0E0F12",
          digit: "#FFF4DC",
        },
        bulb: {
          socket: "#8E1424",
          lit: "#FFF3CF",
          unlit: "#B8747C",
        },
        // Night (the daily only)
        night: {
          DEFAULT: "#14171C",
          surface: "#1F232B",
          ink: "#FFF4DC",
          muted: "#9AA3AD",
          hairline: "#3A404B",
          lawn: "#1F4D33",
          hit: "#3DDC84",
          miss: "#8B94A0",
        },

        // Legacy aliases onto B3
        "ink-soft": "#16181D",
        "ink-mute": "#4F5B67",
        "ink-quiet": "#6A7682",
        rule: "#C9D8E4",
        paper: "#E4F1FB",
        "paper-strong": "#FFF4DC",
        "paper-default": "#FFF4DC",
        "paper-mute": "#9AA3AD",
        "paper-quiet": "#9AA3AD",
        cream: "#FFFFFF",
        accent: "#16181D",
        moss: "#12703F",
        flag: "#5B6472",
        gold: "#12703F",
        spot: "#FFCE1F",
        emerald: "#12703F",
        velvet: "#8E1424",
      },
      // Legacy alpha steps. "paper-*" is light-on-dark text (cream at night),
      // "ink-*" is ink at an opacity. Flat fills only: no backdrop blur.
      backgroundColor: {
        "paper-95": "rgba(255,244,220,0.95)",
        "paper-80": "rgba(255,244,220,0.80)",
        "paper-60": "rgba(255,244,220,0.60)",
        "paper-40": "rgba(255,244,220,0.40)",
        "paper-20": "rgba(255,244,220,0.20)",
        "paper-15": "rgba(255,244,220,0.15)",
        "paper-08": "rgba(255,244,220,0.08)",
        "ink-70": "rgba(22,24,29,0.70)",
        "ink-55": "rgba(22,24,29,0.55)",
        "ink-12": "rgba(22,24,29,0.12)",
        "ink-08": "rgba(22,24,29,0.08)",
        "ink-06": "rgba(22,24,29,0.06)",
        "ink-04": "rgba(22,24,29,0.04)",
      },
      textColor: {
        "paper-95": "#FFF4DC",
        "paper-80": "#FFF4DC",
        "paper-60": "#9AA3AD",
        "paper-40": "#9AA3AD",
        "ink-55": "#4F5B67",
      },
      borderColor: {
        "paper-20": "#3A404B",
        "ink-15": "#8FA6B8",
        "ink-12": "#C9D8E4",
        "ink-08": "#C9D8E4",
      },
      fontFamily: {
        // Words are Montserrat, numbers are Archivo (condensed).
        display: ["var(--font-words)", "system-ui", "sans-serif"],
        sans: ["var(--font-words)", "system-ui", "sans-serif"],
        words: ["var(--font-words)", "system-ui", "sans-serif"],
        num: ["var(--font-numbers)", "system-ui", "sans-serif"],
        mono: ["var(--font-numbers)", "system-ui", "sans-serif"],
      },
      fontSize: {
        // Step names kept from the old scale so existing components keep
        // snapping to a step; values retuned for Montserrat (wide set).
        xs: ["12px", { lineHeight: "16px" }],
        sm: ["13px", { lineHeight: "18px" }],
        base: ["16px", { lineHeight: "24px" }],
        md: ["17px", { lineHeight: "24px" }],
        lg: ["20px", { lineHeight: "26px" }],
        xl: ["24px", { lineHeight: "28px" }],
        "2xl": ["30px", { lineHeight: "34px" }],
        "3xl": ["40px", { lineHeight: "44px" }],
        "display-l": ["clamp(30px,5vw,56px)", { lineHeight: "1.07" }],
        "display-xl": ["clamp(36px,6vw,56px)", { lineHeight: "1.07" }],
        // B3 named steps
        label: ["12px", { lineHeight: "16px", fontWeight: "600" }],
        body: ["16px", { lineHeight: "24px", fontWeight: "500" }],
        title: ["20px", { lineHeight: "26px", fontWeight: "700" }],
        display: ["30px", { lineHeight: "34px", fontWeight: "800" }],
        "display-desk": ["56px", { lineHeight: "60px", fontWeight: "800" }],
      },
      maxWidth: {
        narrow: "440px",
        default: "760px",
        wide: "1080px",
      },
      borderRadius: {
        // B3: 3px cells/riders, 6px sign, 10px cards/buttons. No pills.
        cell: "3px",
        rider: "3px",
        sign: "6px",
        card: "10px",
        button: "10px",
        "2": "10px",
        "3": "10px",
        "4": "10px",
        "5": "10px",
        "6": "10px",
        "7": "10px",
        pill: "10px",
      },
      boxShadow: {
        // One shadow by day: the hard noon shadow, straight down. No blur.
        noon: "0 4px 0 #B9CCDA",
        pressed: "0 1px 0 #B9CCDA",
        rider: "0 3px 0 rgba(22,24,29,0.28)",
        "soft-card": "0 4px 0 #B9CCDA",
        photo: "0 4px 0 #B9CCDA",
        "btn-cta": "0 4px 0 #B9CCDA",
        modal: "0 4px 0 #B9CCDA",
        card: "0 4px 0 #B9CCDA",
        "icon-sm": "0 3px 0 #B9CCDA",
        "icon-inset": "none",
        "focus-ring": "0 0 0 3px #16181D",
      },
      transitionTimingFunction: {
        DEFAULT: "cubic-bezier(0.2, 0, 0, 1)",
        out: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        standard: "cubic-bezier(0.2, 0, 0, 1)",
        slap: "cubic-bezier(0.7, 0, 1, 1)",
        drop: "cubic-bezier(0.55, 0, 1, 0.45)",
        settle: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        swing: "cubic-bezier(0.34, 1.56, 0.64, 1)",
      },
      keyframes: {
        fadeUp: {
          from: { opacity: "0", transform: "translateY(12px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        scaleIn: {
          from: { opacity: "0", transform: "scale(0.96)" },
          to: { opacity: "1", transform: "scale(1)" },
        },
        confettiFall: {
          "0%": { transform: "translateY(-20vh) rotate(0deg)", opacity: "1" },
          "100%": { transform: "translateY(110vh) rotate(720deg)", opacity: "0" },
        },
      },
      animation: {
        "fade-up": "fadeUp 300ms cubic-bezier(0.2,0.8,0.2,1) both",
        "scale-in": "scaleIn 240ms cubic-bezier(0.2,0.8,0.2,1) both",
        "confetti-fall": "confettiFall var(--dur) var(--delay) linear forwards",
      },
    },
  },
  plugins: [],
};
