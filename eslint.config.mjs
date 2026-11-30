// ESLint flat config. Next 16 removed `next lint` and the legacy
// .eslintrc path, so lint runs through the ESLint CLI directly with the
// presets shipped by eslint-config-next.
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,

  // Baseline at CI-gate introduction: these rules had existing violations
  // when lint first ran under the Next 16 presets (the react-hooks v7
  // React Compiler rules are new in eslint-config-next 16). They report as
  // warnings so the gate can go in green without touching app code.
  // Ratchet each one back to "error" as its violations are fixed.
  {
    rules: {
      "react/no-unescaped-entities": "warn",
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/static-components": "warn",
    },
  },

  // Root config files (next/postcss/tailwind) are CommonJS by design.
  {
    files: ["*.config.js"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },

  // Test mocks define inline components; display names add nothing there.
  {
    files: ["**/__tests__/**", "test/**", "**/*.test.{ts,tsx}"],
    rules: { "react/display-name": "off" },
  },

  // CLI scripts parse loose argv/JSON; `any` is tolerated there.
  {
    files: ["scripts/**"],
    rules: { "@typescript-eslint/no-explicit-any": "warn" },
  },

  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    ".cache/**",
    // Static design exports (HTML/JSX mockups), not part of the app build.
    "export_amazon/**",
    "next-env.d.ts",
    // live/ build output (wrangler --dry-run bundle, local wrangler state)
    "live/dist/**",
    "live/.wrangler/**",
  ]),
]);
