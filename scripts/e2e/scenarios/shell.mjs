/** The header in every state, pages without accounts, and what the server sends with every answer. */
import { allText, openStart } from "../lib/ui.mjs";
import { openOwnReview } from "./notes.mjs";
import { accountButton, signInLink } from "./sign-in.mjs";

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

/** Everything in the header can be seen and stays in it, the name of the app in full, and the page does not scroll sideways. */
async function fits(check, page, label) {
  const { sideways, outside, cut, tall } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const shown = [...document.querySelectorAll("header a, header button")].filter((element) => element.getClientRects().length > 0);
    const name = shown[0];
    const text = document.createRange();
    text.selectNodeContents(name);
    return {
      sideways: document.documentElement.scrollWidth - width,
      outside: shown
        .filter((element) => element.getBoundingClientRect().right > width + 1 || element.getBoundingClientRect().left < -1)
        .map((element) => element.getAttribute("aria-label") ?? element.textContent),
      cut: text.getBoundingClientRect().width > name.getBoundingClientRect().width + 1,
      tall: shown
        .filter((element) => element.getBoundingClientRect().top < -1 || element.getBoundingClientRect().bottom > document.querySelector("header").getBoundingClientRect().bottom + 1)
        .map((element) => element.getAttribute("aria-label") ?? element.textContent),
    };
  });
  check(`${label}: no sideways scrolling`, sideways <= 0, `${sideways} pixels`);
  check.equal(`${label}: everything in the header is inside the window`, outside, []);
  check.equal(`${label}: the name of the app is not cut`, cut, false);
  check.equal(`${label}: nothing in the header is taller than the header`, tall, []);
}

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
          await (as === undefined ? signInLink(page) : accountButton(page)).waitFor();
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
        for (const as of ["octocat", undefined]) {
          const who = as === undefined ? "signed out" : "signed in";
          for (const width of [320, 375, 768, 1024, 1440]) {
            const isMobile = width < 1024;
            const { page } = await people.visitor({ viewport: { width, height: 800 }, isMobile, hasTouch: isMobile, as });
            for (const path of ["/settings", "/evals"]) {
              await page.goto(path, { waitUntil: "networkidle" });
              await (as === undefined ? signInLink(page) : accountButton(page)).waitFor();
              await fits(check, page, `${path}, ${who}, ${width} px`);
            }
            check.equal(`${who}, ${width} px: the text is twice as large`, await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "32px");
            await page.goto("/settings", { waitUntil: "networkidle" });
            const { width: wide, height } = await page.getByRole("switch", { name: "Single-key shortcuts" }).boundingBox();
            check(`${who}, ${width} px: a switch keeps its shape`, Math.abs(wide / height - 1.7) < 0.05, `${wide} x ${height}`);
            if (as === undefined) continue;
            const inBar = await page.getByRole("banner").getByRole("link", { name: "Reviews", exact: true }).count();
            await accountButton(page).click();
            await page.getByRole("menuitem", { name: "Settings" }).waitFor();
            const inMenu = await page.getByRole("menuitem", { name: "Reviews" }).count();
            check.equal(`${width} px: Reviews is in the bar or in the menu`, inBar + inMenu, 1);
          }
        }
      } finally {
        await close();
      }
    },
  },
  {
    name: "Header: more space between letters and words",
    async run({ check, people }) {
      await people.fresh("one");
      for (const as of ["octocat", undefined]) {
        for (const width of [320, 375, 768]) {
          const { page } = await people.visitor({ viewport: { width, height: 800 }, as });
          await page.goto("/settings", { waitUntil: "networkidle" });
          await (as === undefined ? signInLink(page) : accountButton(page)).waitFor();
          // The values of WCAG 1.4.12.
          await page.addStyleTag({ content: "* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }" });
          await fits(check, page, `${as === undefined ? "signed out" : "signed in"}, ${width} px`);
        }
      }
    },
  },
  {
    name: "The line between the two sides: 24 pixels to hold it, and no control below them",
    async run({ check, people }) {
      await people.fresh();
      const pages = {
        "/": openStart,
        "/reviews": (page) => page.goto("/reviews").then(() => page.locator("[data-run]").first().waitFor()),
        "/pulls": (page) => page.goto("/pulls").then(() => page.locator("[data-pull]").first().waitFor()),
        "a review": (page) => openOwnReview(people, page),
      };
      for (const height of [900, 440]) {
        const { page } = await people.visitor({ as: "octocat", viewport: { width: 1440, height } });
        for (const [name, open] of Object.entries(pages)) {
          await open(page);
          const label = `${name}, ${height} px high`;
          const { square, below } = await page.evaluate(() => {
            const line = document.querySelector('[role="separator"][aria-valuenow]');
            const isHeld = (x, y) => document.elementFromPoint(x, y) === line;
            const { left, top } = line.getBoundingClientRect();
            const inside = Array.from({ length: 24 }, (_, n) => n);
            const points = inside.flatMap((x) => inside.map((y) => [left + x, top + y]));
            const square = points.every(([x, y]) => isHeld(x, y));
            line.style.pointerEvents = "none";
            const below = points.map(([x, y]) => document.elementFromPoint(x, y)?.closest("a, button, input, select, textarea, summary, label"));
            line.style.pointerEvents = "";
            return { square, below: [...new Set(below)].filter(Boolean).map((element) => element.getAttribute("aria-label") ?? element.textContent) };
          });
          check(`${label}: it can be held on 24 by 24 pixels`, square);
          check.equal(`${label}: no control lies there`, below, []);
        }
        const line = page.getByRole("separator").and(page.locator("[aria-valuenow]"));
        const { x, y } = await line.boundingBox();
        await page.mouse.click(x + 22, y + 20);
        check.equal(`${height} px high: a press at its end goes to the next width`, await line.getAttribute("aria-valuenow"), "560");
        await check.eventually(`${height} px high: and takes the line along`, async () => Math.round((await line.boundingBox()).x - x), 160);
        await page.mouse.move((await line.boundingBox()).x + 22, y + 20);
        await page.mouse.down();
        await page.mouse.move(400, y + 20, { steps: 4 });
        await page.mouse.up();
        const width = Number(await line.getAttribute("aria-valuenow"));
        check(`${height} px high: it can be dragged there as well`, width > 370 && width < 420, String(width));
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
      for (const path of ["/sign-in", "/settings", "/reviews", "/pulls"]) {
        await page.goto(path, { waitUntil: "networkidle" });
        await page.waitForTimeout(300);
        check.equal(`${path}: the tab says that there is no such page`, await page.title(), "Page not found");
      }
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
