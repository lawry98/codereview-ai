import { createHash } from "node:crypto";

import { EXPECTED, FAKE_KEY_LINES, FAKE_TOKEN } from "../fixtures.mjs";
import {
  allText,
  fileSection,
  findingAt,
  openFile,
  openFinding,
  openStart,
  pathOf,
  reviewUrl,
  runDetails,
  START_TITLE,
  submitUrl,
  waitForPhase,
  waitForShareId,
  whereIs,
} from "../lib/ui.mjs";

const { storefront, withoutPatch, repository, platform } = EXPECTED;
const blob = (project, sha, path) => `https://github.com/${project}/blob/${sha}/${path.split("/").map(encodeURIComponent).join("/")}`;
const inStorefront = (path) => blob("e2e-public/storefront", storefront.headSha, path);

const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const secretsIn = (haystack) => [FAKE_TOKEN, ...FAKE_KEY_LINES].filter((secret) => haystack.includes(secret)).length;

/** Every link that leaves the app, as `{ href, rel, target }`. */
const outsideLinks = (root) =>
  root.locator('a[href^="http"]').evaluateAll((links) =>
    links
      .filter((link) => new URL(link.href).origin !== location.origin)
      .map((link) => ({ href: link.getAttribute("href"), rel: link.rel, target: link.target })),
  );

/** Everything that must hold on a page that shows the change, both right after the run and on its share link. */
async function checkDiff(check, page) {
  const tab = page.getByRole("tab", { name: "Changes" });
  check.equal("the tab is called Changes, and is open", await tab.getAttribute("aria-selected"), "true");
  check.equal("every file of the change is there", await page.locator("[data-source-kind] [data-file]").count(), storefront.files);

  const orders = fileSection(page, storefront.sql.path);
  const sql = await findingAt(page, storefront.sql);
  check("the finding in the diff is in the list", sql !== null);
  if (sql !== null) {
    const row = orders.locator(`[data-line="${storefront.sql.line}"][data-row="add"]`);
    check.equal("it starts at its line of the diff", (await row.getAttribute("data-finding-start"))?.split(" ").includes(sql.id), true);
  }

  // Every state of a file that GitHub can send.
  const says = async (label, path, expected) => {
    const shown = await text(await openFile(page, path));
    check(label, shown.includes(expected), shown);
  };
  await says("a binary file", "assets/banner.png", "No changed lines: the file is binary, or only its permissions changed.");
  await says("a file that is too large for GitHub", "data/catalogue.json", "GitHub sends no diff for this file: it is binary or too large.");
  await says("a new file has its number of lines", storefront.hash.path, "New file, 11 lines");
  await says("a removed file", "src/legacy/cart.js", "Deleted, 4 lines");
  await says("a renamed file names its old path", "src/utils/price.ts", "Renamed from src/lib/format-price.ts");

  const links = Object.fromEntries(
    await page
      .locator("[data-source-kind] [data-file]")
      .evaluateAll((files) =>
        files.map((file) => [
          file.getAttribute("data-file"),
          [...file.querySelectorAll("a")].find((link) => /^Open file/.test(link.textContent))?.getAttribute("href") ?? null,
        ]),
      ),
  );
  for (const path of [storefront.sql.path, "assets/banner.png", "data/catalogue.json", ...Object.values(storefront.hostilePaths)]) {
    check.equal(`"Open file" leads to the reviewed commit: ${path}`, links[path], inStorefront(path));
  }
  const removed = createHash("sha256").update("src/legacy/cart.js").digest("hex");
  check.equal(
    '"Open file" of a removed file leads to the pull request',
    links["src/legacy/cart.js"],
    `${storefront.url}/files#diff-${removed}`,
  );
  const outside = await outsideLinks(page.locator("[data-source-kind]"));
  check.equal("all links in the diff go to github.com", outside.filter(({ href }) => !href.startsWith("https://github.com/")), []);
  check.equal(
    "none of them tells where it came from",
    outside.filter(({ rel, target }) => target !== "_blank" || !/\bnoreferrer\b/.test(rel) || !/\bnoopener\b/.test(rel)),
    [],
  );

  // The finding on a line that the diff does not show.
  const log = await findingAt(page, storefront.log);
  check("the finding outside the diff is in the list", log !== null);
  if (log !== null) {
    const note = await openFinding(page, log.id);
    const place = note.getByRole("link", { name: new RegExp(`^Line ${storefront.log.line}, not in the diff`) });
    check.equal("its note says so, and links to the line", await place.getAttribute("href"), `${inStorefront(storefront.log.path)}#L${storefront.log.line}`);
    check.equal("its note is in its file", await orders.locator(`section#${log.id}`).count(), 1);
  }

  // A key in the change.
  const deploy = await openFile(page, storefront.afterKey.path);
  check("a key in the diff is hidden", (await text(deploy)).includes("[REDACTED]"));
  const after = deploy.locator('[data-row="add"]').filter({ hasText: "retries = 5" });
  check.equal("the lines after it keep their numbers", await after.getAttribute("data-line"), String(storefront.afterKey.line));

  // Names and titles that try to be more than text.
  check.equal("no name or title ran as code", await page.evaluate(() => window.__pwned ?? null), null);
  check.equal("no name or title became an element", await page.locator('img[src="x"]').count(), 0);
  check("a hostile name is shown as text", (await allText(page)).includes(storefront.hostilePaths.html));
}

export const REVIEWS = [
  {
    name: "Pull request: the diff with its findings",
    async run({ check, newVisitor, app, fake }) {
      const { page, problems } = await newVisitor();
      const before = fake.state.requests.length;
      await reviewUrl(page, storefront.url);
      const id = await waitForShareId(page);
      await checkDiff(check, page);

      const files = page.locator("[data-source-kind] [data-file]");
      const rates = await openFile(page, storefront.rates.path);
      check("a diff that is cut says so", (await text(rates)).includes("The rest of this diff is not shown."));
      const shown = await rates.locator('[data-row="add"]').count();
      check("and shows what there is of it", shown > 500 && shown < storefront.rates.changed, `${shown} lines`);
      const pane = await text(page.getByRole("region", { name: "Source" }));
      check("the bar counts the files", pane.includes(`${await files.count()} files`));
      check("nothing says that files are missing", !/First \d+ files|more files than are listed/.test(pane));

      const stored = await (await fetch(`${app.base}/api/runs/${id}`)).text();
      const shared = await (await fetch(`${app.base}/r/${id}`)).text();
      check.equal("no secret of the change is in the page", secretsIn(await page.content()), 0);
      check.equal("no secret of the change is in the saved run", secretsIn(stored), 0);
      check.equal("no secret of the change is on the share page", secretsIn(shared), 0);
      check("the saved run names the reviewed commit", stored.includes(storefront.headSha));

      const own = fake.state.requests.slice(before);
      check.equal("GitHub was only read from, without a token", own.filter(({ method, authorization }) => method !== "GET" || authorization), []);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Pull request: titles, copy and run details",
    async run({ check, newVisitor }) {
      const { page } = await newVisitor();
      await reviewUrl(page, storefront.url);
      await waitForShareId(page);

      const sql = await findingAt(page, storefront.sql);
      const note = await openFinding(page, sql.id);
      const [title, issue] = await note.locator("p").evaluateAll((all) => all.slice(0, 2).map((paragraph) => paragraph.textContent.trim()));
      check("the note has a title of at most 80 characters, without a full stop", title.length > 0 && title.length <= 80 && !title.endsWith("."), title);
      check("the issue stands below it, in full", issue.length > title.length, issue);
      check("the list shows the title", sql.text.includes(title), sql.text);
      check("the list does not repeat the issue", !sql.text.includes(issue), sql.text);

      await note.getByRole("button", { name: "Copy finding" }).click();
      await check.eventually("a copied finding starts with its title", () => page.evaluate(async () => (await navigator.clipboard.readText()).split("\n")[0]), `**${title}**`);

      const details = await runDetails(page);
      check.equal("the run details name the Mock provider", [details.Provider, details.Model].map(Boolean), [true, true]);
      check("they have the tokens", details.Tokens !== undefined);
      check.equal("they have no cost, because nothing was paid", details.Cost, undefined);
      check.equal("they do not say that the review is not saved", details.Link, undefined);
    },
  },
  {
    name: "Pull request: while the review is running",
    async run({ check, newVisitor, fake }) {
      const { page } = await newVisitor();
      const release = fake.hold(({ path }) => path.startsWith("/repos/e2e-public/storefront/contents/"));
      try {
        await openStart(page);
        await submitUrl(page, storefront.url);
        await waitForPhase(page, "running");
        await check.eventually("the diff is there before the first finding", () => page.locator('[data-source-kind="github"] [data-line]').count().then((count) => count > 0), true);
        check.equal("the address and the tab are still those of the start page", [pathOf(page), await page.title()], ["/", START_TITLE]);

        await page.getByRole("button", { name: "Stop" }).click();
        await waitForPhase(page, "cancelled");
        check.equal("a stopped review keeps both", [pathOf(page), await page.title()], ["/", START_TITLE]);
        check.equal("and offers no link", await page.getByRole("button", { name: "Copy link" }).count(), 0);
      } finally {
        release();
      }

      await page.getByRole("button", { name: "Run again" }).click();
      await waitForPhase(page, "done");
      await waitForShareId(page);
      check("run again: the finished review gets its address", true);
    },
  },
  {
    name: "Pull request: without any patch",
    async run({ check, newVisitor }) {
      const { page } = await newVisitor();
      await reviewUrl(page, withoutPatch.url);
      await waitForShareId(page);
      const pane = page.locator("[data-source-kind]");
      const sentence = "GitHub sent no diff for this pull request. Each location opens the file on GitHub.";
      check("it says why there is no code", (await text(pane)).includes(sentence), (await text(pane)).slice(0, 200));
      check.equal("the tab is called Findings by file", await page.getByRole("tab", { name: "Findings by file" }).count(), 1);
      check.equal("there is no line of code", await pane.locator("[data-line]").count(), 0);
      const href = await pane.getByRole("link", { name: /^Lines? \d+/ }).first().getAttribute("href");
      const start = `${blob("e2e-public/storefront", withoutPatch.headSha, withoutPatch.path)}#L`;
      check("a location leads to its line at the reviewed commit", href.startsWith(start), href);
    },
  },
  {
    name: "Repository: findings by file",
    async run({ check, newVisitor }) {
      const { page } = await newVisitor();
      await reviewUrl(page, repository.url);
      await waitForShareId(page);
      const pane = page.locator("[data-source-kind]");
      const sentence = "Source code is not shown for repository reviews. Each location opens the file on GitHub.";
      check("it says why there is no code", (await text(pane)).includes(sentence), (await text(pane)).slice(0, 200));
      check.equal("there is no line of code", await pane.locator("[data-line]").count(), 0);
      const links = await pane.getByRole("link", { name: /^Lines? \d+/ }).evaluateAll((all) => all.map((link) => link.href));
      const start = `${blob("e2e-public/storefront", repository.headSha, "")}`;
      check("there are findings", links.length > 0);
      check.equal("each location leads to a line at the reviewed commit", links.filter((href) => !href.startsWith(start) || !/#L\d+/.test(href)), []);

      const opened = page.context().waitForEvent("page");
      await pane.getByRole("link", { name: /^Lines? \d+/ }).first().click();
      const github = await opened;
      await github.waitForLoadState();
      check.equal("the link opens github.com in a new tab", `${await github.title()} ${github.url()}`, `Fake GitHub ${links[0]}`);
      check.equal("which cannot reach back", await github.evaluate(() => [window.opener, document.referrer]), [null, ""]);
    },
  },
  {
    name: "Pull request: very large",
    async run({ check, newVisitor, app }) {
      const { page, problems } = await newVisitor();
      await reviewUrl(page, platform.url);
      const id = await waitForShareId(page);
      const pane = page.locator("[data-source-kind]");
      const all = await text(pane);
      check("it says that there are more files", all.includes("This pull request changes more files than are listed here."));
      check("so does the bar", (await text(page.getByRole("region", { name: "Source" }))).includes("First 300 files"));
      check.equal("it lists the first 300 files", await pane.locator("[data-file]").count(), 300);
      const rows = await pane.locator("[data-line]").count();
      check("it draws only a part of the lines at first", rows > 0 && rows < 3_000, `${rows} lines`);
      const last = await text(await openFile(page, platform.last));
      check("a file whose diff is left out says so", last.includes("This diff is left out because the pull request is large."), last);
      const saved = await (await fetch(`${app.base}/api/runs/${id}`)).text();
      check("the saved run stays below its limit", Buffer.byteLength(saved) < 520 * 1024, `${Buffer.byteLength(saved)} bytes`);
      check("the findings are saved", (await page.locator("aside li[data-finding-id]").count()) > 0 && saved.includes('"type":"finding"'));
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Share link: somebody else opens it",
    async run({ check, newVisitor, app }) {
      const { page } = await newVisitor();
      await reviewUrl(page, storefront.url);
      const id = await waitForShareId(page);
      await page.getByRole("button", { name: "Copy link" }).click();
      await check.eventually("Copy link copies this address", () => page.evaluate(() => navigator.clipboard.readText()), `${app.base}/r/${id}`);

      const { page: other, problems } = await newVisitor();
      await other.goto(`/r/${id}`, { waitUntil: "networkidle" });
      await waitForPhase(other, "done");
      check.equal("its title names the pull request", await other.title(), "Review of e2e-public/storefront#418");
      await checkDiff(check, other);
      check.equal("it has no cost either", (await runDetails(other)).Cost, undefined);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Pasted code: the address stays",
    async run({ check, newVisitor }) {
      const { page } = await newVisitor();
      await openStart(page);
      await page.getByRole("group", { name: "Review input" }).getByRole("button", { name: /code/i }).click();
      await page.getByRole("button", { name: "Try a sample" }).click();
      await page.getByRole("button", { name: "Review", exact: true }).click();
      await waitForPhase(page, "done");
      check.equal("a review of pasted code is not saved, so it has no address", [new URL(page.url()).pathname, await page.title()], ["/", START_TITLE]);
      check.equal("and no link", await page.getByRole("button", { name: "Copy link" }).count(), 0);
      const details = await runDetails(page);
      check.equal("it has no cost with the Mock provider", details.Cost, undefined);
      await page.getByRole("banner").getByRole("link", { name: "CodeReview AI" }).click();
      await check.eventually("the name of the app leaves it all the same", async () => (await whereIs(page)).screen, "start");
    },
  },
];
