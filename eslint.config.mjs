// ESLint flat config. `next lint` was removed in Next 16, so `npm run lint`
// runs ESLint directly with Next's core-web-vitals + TypeScript presets.
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const config = [
  ...nextVitals,
  ...nextTs,
  {
    // React Compiler-era rules from eslint-plugin-react-hooks v7. They flag
    // long-standing patterns across the app (reading localStorage into state
    // in an effect, Math.random in a memoised initialiser). Advisory until the
    // codebase opts into the compiler.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/static-components": "warn",
    },
  },
  {
    // vi.mock factories define throwaway passthrough components.
    files: ["**/__tests__/**", "test/**"],
    rules: { "react/display-name": "off" },
  },
  {
    ignores: [".next/**", "node_modules/**", "design/**", "export_amazon/**", "public/**", "next-env.d.ts"],
  },
];

export default config;
