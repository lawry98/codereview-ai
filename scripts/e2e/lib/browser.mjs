/**
 * The browser of the scenarios: Playwright's Chromium, which can reach the app on this machine and the fake github.com,
 * and nothing else.
 *
 * Playwright is not a dependency of this project. It has to be installed on the machine, where CommonJS resolution finds
 * it (a global install, with `NODE_PATH` pointing at its `node_modules`), together with its full Chromium. Nothing is
 * ever downloaded from here.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

import { SetupError } from "./env.mjs";

const require = createRequire(import.meta.url);

export function loadPlaywright() {
  let entry;
  try {
    entry = require.resolve("playwright");
  } catch {
    throw new SetupError(
      "Playwright was not found. It is not a dependency of this project: install it globally (npm install -g playwright, " +
        "then playwright install chromium) and set NODE_PATH to the output of `npm root -g`.",
    );
  }
  const { chromium } = require(entry);
  if (!existsSync(chromium.executablePath())) {
    throw new SetupError(`Playwright's Chromium is missing (${chromium.executablePath()}): run playwright install chromium`);
  }
  return chromium;
}

/** The rules every accessibility check uses: WCAG 2.0 to 2.2, levels A and AA. */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** axe-core comes with the ESLint rules of Next.js. When it does not, the accessibility checks are skipped, not failed. */
function loadAxe() {
  try {
    return require("axe-core").source;
  } catch {
    return null;
  }
}

/** One entry for each element that breaks a rule. */
async function runAxe(page) {
  const { violations } = await page.evaluate(
    (tags) => globalThis.axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations"] }),
    AXE_TAGS,
  );
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ target, any, all, none }) => ({
      id,
      target: target.join(" "),
      reason: [...any, ...all, ...none][0]?.message ?? "",
    })),
  );
}

const isCovered = ({ id, reason }) => id === "target-size" && reason.includes("obscured");
const describe = ({ id, target, reason }) => `${id}: ${target}: ${reason}`;

/**
 * Chromium takes the proxy of the machine unless it is told not to, and then opens the real github.com. So: no proxy,
 * github.com is the fake, and no other name resolves at all. `page.route` would not do, as it does not see redirects.
 */
export async function launchBrowser(chromium, { pagesPort, headed = false, settings = [] }) {
  const browser = await chromium.launch({
    headless: !headed,
    // The headless shell has no back/forward cache, and Playwright turns it off in the full browser.
    channel: "chromium",
    ignoreDefaultArgs: ["--disable-back-forward-cache"],
    args: [
      "--no-proxy-server",
      `--host-resolver-rules=MAP github.com:443 127.0.0.1:${pagesPort}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
      ...settings,
    ],
  });
  try {
    await assertBrowserIsCutOff(browser);
  } catch (error) {
    await browser.close();
    throw error;
  }
  return browser;
}

/** Looks before anything else happens whether github.com is the fake, and whether another host is out of reach. */
async function assertBrowserIsCutOff(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const page = await context.newPage();
    await page.goto("https://github.com/e2e-check");
    if ((await page.title()) !== "Fake GitHub") throw new SetupError("the browser does not open the fake github.com");
    const reached = await page.goto("https://api.github.com/", { timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    if (reached) throw new SetupError("the browser can reach other machines");
  } finally {
    await context.close();
  }
}

export const DESKTOP = { width: 1440, height: 900 };
export const TABLET = { width: 820, height: 1180 };
export const PHONE = { width: 375, height: 812 };

/** Hands out pages, each in a context of its own (its own cookies and storage), and remembers what went wrong in them. */
export function createVisitors(browser, base) {
  const axe = loadAxe();
  const contexts = new Set();

  /** `prefetch: false`: what Next.js loads in advance never arrives, as on a bad line, so each step has to do without. */
  async function newVisitor({ viewport = DESKTOP, theme = "light", prefetch = true } = {}) {
    const context = await browser.newContext({
      viewport,
      baseURL: base,
      colorScheme: theme,
      hasTouch: viewport.width < 1024,
      isMobile: viewport.width < 768,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
      // The fake github.com has a certificate that nobody signed.
      ignoreHTTPSErrors: true,
    });
    contexts.add(context);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    if (!prefetch) {
      await context.route("**/*", (route) => {
        const headers = route.request().headers();
        const early = "next-router-prefetch" in headers || "next-router-segment-prefetch" in headers;
        return early ? route.abort("blockedbyclient") : route.continue();
      });
    }
    const problems = [];
    context.on("page", (opened) => watch(opened, problems));
    return { context, page: await context.newPage(), problems };
  }

  function watch(page, problems) {
    page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      // The browser logs every answer above 399 on its own. Which answers are right is up to each scenario.
      if (/^Failed to load resource: the server responded with a status of 4/.test(message.text())) return;
      // Only `prefetch: false` above ends requests like this.
      if (message.text().includes("net::ERR_BLOCKED_BY_CLIENT")) return;
      problems.push(`console: ${message.text()}`);
    });
    page.on("request", (request) => {
      const { protocol, origin, hostname } = new URL(request.url());
      if (!/^https?:$/.test(protocol) || origin === base || hostname === "github.com") return;
      problems.push(`request to ${hostname}`);
    });
  }

  return {
    newVisitor,
    hasAxe: axe !== null,
    /** WCAG A and AA violations, one line each; null without axe-core. */
    async violations(page) {
      if (axe === null) return null;
      await page.evaluate(axe);
      const found = await runAxe(page);
      if (!found.some(isCovered)) return found.map(describe);
      // A bar that stays in view covers what scrolls below it. A control counts only when it is covered elsewhere, too.
      await page.evaluate(() => window.scrollBy(0, window.scrollY > 200 ? -150 : 150));
      const again = new Set((await runAxe(page)).filter(isCovered).map(({ target }) => target));
      return found.filter((violation) => !isCovered(violation) || again.has(violation.target)).map(describe);
    },
    async closeAll() {
      await Promise.all([...contexts].map((context) => context.close()));
      contexts.clear();
    },
  };
}
