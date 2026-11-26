import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const config = [
  ...nextVitals,
  ...nextTypescript,
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "playwright-report/**",
      "test-results/**",
      "src/platform/supabase/database.types.ts",
      "next-env.d.ts",
      // Git-ignored private operator folders (real exports, local rehearsal scripts).
      ".private/**",
      "private/**",
    ],
  },
];

export default config;
