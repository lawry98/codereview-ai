/**
 * First-load JavaScript: the gzipped size of every script the HTML of a page names, without the ones for browsers that
 * have no modules. The limits are a little above what the pages have today. Whoever passes one should first look for
 * code that can load on demand.
 *
 * `npm run e2e` measures it on every run. Alone, against a server that is already up: `node scripts/e2e/size.mjs <url>`.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const SIZE_LIMITS_KIB = {
  "/": 264,
  "/evals": 157,
  "/r/demo-ts-sql-injection": 228,
};

/** The pages of accounts have their own code, on top of the same frame. */
export const ACCOUNT_SIZE_LIMITS_KIB = { ...SIZE_LIMITS_KIB, "/sign-in": 200, "/reviews": 200, "/pulls": 200, "/settings": 200 };

/** KiB of gzipped JavaScript that `route` loads at first. */
export async function firstLoadKib(base, route, cookie = "") {
  const response = await fetch(base + route, { headers: cookie === "" ? {} : { cookie } });
  if (!response.ok) throw new Error(`GET ${route} answered ${response.status}`);
  const html = await response.text();
  const sources = [...html.matchAll(/<script\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => !/\bnomodule\b/i.test(tag))
    .flatMap((tag) => /\bsrc="([^"]+\.js[^"]*)"/.exec(tag)?.[1] ?? []);
  let bytes = 0;
  for (const source of new Set(sources)) {
    const script = await fetch(new URL(source.replaceAll("&amp;", "&"), base));
    if (!script.ok) throw new Error(`GET ${source} answered ${script.status}`);
    bytes += gzipSync(Buffer.from(await script.arrayBuffer())).length;
  }
  if (bytes === 0) throw new Error(`${route} names no scripts`);
  return bytes / 1024;
}

export async function measureSizes(base, { limits = SIZE_LIMITS_KIB, cookie } = {}) {
  const sizes = [];
  for (const [route, limit] of Object.entries(limits)) {
    sizes.push({ route, limit, kib: Number((await firstLoadKib(base, route, cookie)).toFixed(1)) });
  }
  return sizes;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = process.argv[2];
  if (base === undefined) {
    console.error("Usage: node scripts/e2e/size.mjs <address of a running server>");
    process.exit(2);
  }
  const sizes = await measureSizes(base.replace(/\/$/, ""));
  for (const { route, kib, limit } of sizes) console.log(`${kib <= limit ? "pass" : "FAIL"}  ${route}: ${kib} KiB of ${limit}`);
  process.exit(sizes.every(({ kib, limit }) => kib <= limit) ? 0 : 1);
}
