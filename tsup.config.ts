/**
 * tsup build of the two Node bins (DECISIONS P5-plan-16): `dist/cli.mjs` (`codereview`, src/cli) and
 * `dist/mcp-stdio.mjs` (`codereview-mcp`, src/mcp). Run by `npm run build:bins`, which `npm run build` calls after
 * `next build`; `scripts/check-bins.mjs` then smoke-checks the output.
 *
 * - ESM with a `.mjs` extension: package.json has no `"type": "module"` and Octokit is ESM-only.
 * - Every runtime dependency in package.json stays an `import` resolved from node_modules at run time (never
 *   inlined), so Next.js and React could only appear as such imports, which check-bins rejects. Project code (the
 *   `@/` alias from tsconfig.json) and JSON (the demo catalog, the version from package.json) are bundled.
 * - One self-contained file per bin (no shared chunks); `node:` specifiers kept as written.
 */
import { defineConfig } from "tsup";
import packageJson from "./package.json";

/** Matches a package and its subpaths (`@modelcontextprotocol/sdk`, `@modelcontextprotocol/sdk/server/stdio.js`). */
function packagePattern(name: string): RegExp {
  return new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/|$)`);
}

export default defineConfig({
  entry: { cli: "src/cli/index.ts", "mcp-stdio": "src/mcp/bin.ts" },
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  outExtension: () => ({ js: ".mjs" }),
  banner: { js: "#!/usr/bin/env node" },
  tsconfig: "tsconfig.json",
  external: Object.keys(packageJson.dependencies).map(packagePattern),
  splitting: false,
  sourcemap: false,
  removeNodeProtocol: false,
});
