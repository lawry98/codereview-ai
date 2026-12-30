/** The header in every state, pages without accounts, and what the server sends with every answer. */
import { allText } from "../lib/ui.mjs";
import { accountButton, signInButton } from "./sign-in.mjs";

const WIDTHS = [320, 360, 375, 768, 1440];
const FIXED = ["Evals", "GitHub", "theme"];

/** Left edges of what was in the header before there were accounts; null for what a narrow window hides. */
const places = (page) =>
  page.getByRole("banner").evaluate((header) => {
    const all = [...header.querySelectorAll("a, button")];
    const left = (element) => (element === undefined || element.getClientRects().length === 0 ? null : Math.round(element.getBoundingClientRect().left * 10) / 10);
    return [
      left(all.find((element) => element.textContent.trim() === "Evals")),
      left(all.find((element) => /^GitHub/.test(element.textContent.trim()))),
      left(all.find((element) => /theme/i.test(element.getAttribute("aria-label") ?? element.textContent))),
      Math.round(header.getBoundingClientRect().height),
    ];
  });

export const SHELL = [
  {
    name: "Header: nothing moves, whoever is there",
    async run({ check, people, newVisitor }) {
      await people.fresh("one");
      for (const width of WIDTHS) {
        const viewport = { width, height: 800 };
        const seen = {};
        const { page: off } = await newVisitor({ viewport });
        await off.goto("/evals", { waitUntil: "networkidle" });
        seen.off = await places(off);
        for (const [state, as] of [["signed out", undefined], ["signed in", "octocat"]]) {
          const { page } = await people.visitor({ viewport, as });
          let release;
          const held = new Promise((resolve) => (release = resolve));
          await page.route("**/api/auth/session", async (route) => (await held, route.continue()));
          await page.goto("/evals", { waitUntil: "load" });
          await page.waitForTimeout(150);
          const before = await places(page);
          release();
          await (as === undefined ? signInButton(page) : accountButton(page)).waitFor();
          seen[state] = await places(page);
          check.equal(`${width} px, ${state}: nothing moves when the session is known`, seen[state], before);
          const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          check(`${width} px, ${state}: no sideways scrolling`, sideways <= 0, `${sideways} pixels`);
        }
        check.equal(`${width} px: ${FIXED.join(", ")} are in the same place in all states`, [seen["signed out"], seen["signed in"]], [seen.off, seen.off]);
      }
    },
  },
  {
    name: "Header: twice the text size",
    async run({ check, openBrowser }) {
      // The setting of the browser, not a style on the page: it moves the breakpoints as well.
      const { people, close } = await openBrowser(["--blink-settings=defaultFontSize=32"]);
      try {
        await people.fresh("one");
        for (const width of [375, 768, 1440]) {
          const { page } = await people.visitor({ viewport: { width, height: 800 }, as: "octocat" });
          await page.goto("/reviews", { waitUntil: "networkidle" });
          await accountButton(page).waitFor();
          check.equal(`${width} px: the text is twice as large`, await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "32px");
          const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          check(`${width} px: no sideways scrolling`, sideways <= 0, `${sideways} pixels`);
          const outside = await page.getByRole("banner").evaluate((header) =>
            [...header.querySelectorAll("a, button")]
              .filter((element) => element.getClientRects().length > 0)
              .filter((element) => element.getBoundingClientRect().right > innerWidth + 1 || element.getBoundingClientRect().left < -1)
              .map((element) => element.getAttribute("aria-label") ?? element.textContent),
          );
          check.equal(`${width} px: everything in the header is inside the window`, outside, []);
        }
      } finally {
        await close();
      }
    },
  },
  {
    name: "Without accounts: nothing of them is there",
    async run({ check, app, newVisitor }) {
      for (const path of ["/sign-in", "/reviews", "/pulls", "/settings", "/api/account/history", "/api/account/repositories"]) {
        check.equal(`${path} does not exist`, (await fetch(app.base + path)).status, 404);
      }
      check.equal("the session says that it is off", await (await fetch(`${app.base}/api/auth/session`)).json(), { enabled: false });
      const { page, problems } = await newVisitor();
      await page.goto("/", { waitUntil: "networkidle" });
      await page.waitForTimeout(500);
      const text = await allText(page);
      check.equal("no page mentions a sign-in", ["Sign in", "your pull requests", "Your reviews"].filter((word) => text.includes(word)), []);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Headers: no frames, no caching of private answers",
    async run({ check, people }) {
      await people.fresh("one");
      const send = await people.client("octocat");
      for (const path of ["/", "/reviews", "/pulls", "/settings", "/sign-in", "/evals", "/api/health", "/not-a-page"]) {
        const { headers } = await send("GET", path);
        const policy = headers.get("content-security-policy") ?? "";
        const parts = ["frame-ancestors 'none'", "base-uri 'self'", "object-src 'none'", "form-action 'self' https://github.com"];
        check.equal(`${path}: the policy of the page`, parts.filter((part) => !policy.includes(part)), []);
        check.equal(`${path}: nosniff, and no address for others`, [headers.get("x-content-type-options"), headers.get("referrer-policy")], ["nosniff", "same-origin"]);
      }
      for (const path of ["/api/auth/session", "/api/account/history", "/api/account/settings", "/api/account/repositories", "/api/account/runs/unknown"]) {
        const { headers } = await send("GET", path);
        check.equal(`${path}: is kept nowhere`, [headers.get("cache-control"), /\bcookie\b/i.test(headers.get("vary") ?? "")], ["private, no-store", true]);
      }
      for (const path of ["/reviews", "/pulls", "/settings", "/sign-in"]) {
        const { status, text } = await send("GET", path);
        check.equal(`${path}: is there, but not for search engines`, [status, /noindex/.test(text)], [200, true]);
      }
    },
  },
];
