import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // The review engine in src/core/ is framework-agnostic: the web app, GitHub App,
  // MCP server and CLI all call it, so it must not import Next.js, React or app code.
  {
    files: ["src/core/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "next", message: "src/core must stay framework-agnostic (no Next.js)." },
            { name: "react", message: "src/core must stay framework-agnostic (no React)." },
            { name: "react-dom", message: "src/core must stay framework-agnostic (no React)." },
            { name: "@/types", message: "src/core owns its types; do not import app types." },
          ],
          patterns: [
            { group: ["next/*"], message: "src/core must stay framework-agnostic (no Next.js)." },
            { group: ["react/*", "react-dom/*"], message: "src/core must stay framework-agnostic (no React)." },
            {
              group: ["@/app", "@/app/*", "@/components", "@/components/*", "@/lib", "@/lib/*", "@/types/*"],
              message: "src/core must not depend on app code; move shared logic into src/core.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Demo examples are code under review (with planted bugs and their own dependencies), not app code.
    "demo/**",
  ]),
]);

export default eslintConfig;
