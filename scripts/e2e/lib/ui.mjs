/** What a visitor does on the pages, and what can be read from them. Roles, names and `data-` attributes, never classes. */

export const STEP_TIMEOUT_MS = 30_000;

/** What the tab says while no saved review is open. */
export const START_TITLE = "CodeReview AI - AI-Powered Code Analysis";

/** Opens the start page and waits until it works: the examples come from the server after the first view. */
export async function openStart(page) {
  await page.goto("/", { waitUntil: "load" });
  await page
    .getByRole("list", { name: "Demo examples" })
    .getByRole("button")
    .first()
    .waitFor({ timeout: STEP_TIMEOUT_MS });
}

/** Starts the review of a GitHub address on the start page that is open. */
export async function submitUrl(page, url) {
  await page.getByLabel("GitHub pull request or repository URL").fill(url);
  await page.getByRole("button", { name: "Review", exact: true }).click();
}

export async function waitForPhase(page, phase) {
  await page.locator(`[data-phase="${phase}"]`).waitFor({ timeout: STEP_TIMEOUT_MS });
}

/** A finished review of a GitHub address, on a start page of its own. */
export async function reviewUrl(page, url) {
  await openStart(page);
  await submitUrl(page, url);
  await waitForPhase(page, "done");
}

/**
 * The browser's Back and Forward. `page.goBack()` waits for a page to load, which never happens when the browser takes
 * the page out of its back/forward cache. So this only presses the button: ask `check.eventually` for what comes.
 */
export const goBack = (page) => step(page, "back");
export const goForward = (page) => step(page, "forward");

async function step(page, direction) {
  // The answer can get lost, because the page that gives it goes away.
  await page.evaluate((name) => void history[name](), direction).catch(() => {});
  await page.waitForTimeout(150);
}

export const pathOf = (page) => {
  const { pathname, search, hash } = new URL(page.url());
  return pathname + search + hash;
};

/** The address of a saved run, `/r/<id>`, once the page has it. */
export async function waitForShareId(page) {
  await page.waitForURL(/\/r\/[A-Za-z0-9_-]{8,}(#f\d+)?$/, { timeout: STEP_TIMEOUT_MS });
  return new URL(page.url()).pathname.slice("/r/".length);
}

/** Where the visitor is: the address, which screen shows, and what the tab says. */
export async function whereIs(page) {
  const screen = await page.evaluate(() => {
    if (document.querySelector("[data-phase]") !== null) return "review";
    // With the address field or the code editor, whichever was used last.
    if (document.querySelector('[role="group"][aria-label="Review input"]') !== null) return "start";
    return document.querySelector("h1")?.textContent ?? "";
  });
  return { address: pathOf(page), screen, tab: await page.title() };
}

/** The part of the source pane that belongs to one file. Attribute values are quoted by JSON, which CSS reads as well. */
export const fileSection = (page, path) => page.locator(`[data-source-kind] [data-file=${JSON.stringify(path)}]`);

/** The same, opened if it was closed: files without findings are, on a share link and in a large change. */
export async function openFile(page, path) {
  const section = fileSection(page, path);
  const toggle = section.locator("h3 button[aria-expanded]");
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await section.locator('h3 button[aria-expanded="true"]').waitFor({ timeout: STEP_TIMEOUT_MS });
  return section;
}

/** The finding on a line of a file, as the list has it: `{ id, text }`, or null. */
export async function findingAt(page, { path, line }) {
  const place = `${path.split("/").at(-1)}:${line}`;
  const row = page.locator("aside li[data-finding-id]").filter({ hasText: place }).first();
  if ((await row.count()) === 0) return null;
  return { id: await row.getAttribute("data-finding-id"), text: (await row.innerText()).replace(/\s+/g, " ").trim() };
}

/** Opens a finding from the list and returns its note. */
export async function openFinding(page, id) {
  await page.locator(`aside li[data-finding-id="${id}"] a`).click();
  const note = page.locator(`section#${id}`);
  await note.waitFor({ timeout: STEP_TIMEOUT_MS });
  return note;
}

/** The rows of "Run details" as an object. It opens them first. */
export async function runDetails(page) {
  const details = page.locator("details").filter({ has: page.locator("summary", { hasText: "Run details" }) });
  if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
  return details.locator("dl > div").evaluateAll((rows) =>
    Object.fromEntries(rows.map((row) => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent])),
  );
}

/** All text of the page, also what is folded away or only for screen readers. */
export const allText = (page) => page.evaluate(() => document.body.textContent ?? "");

/** How far the page can be scrolled sideways, in pixels. */
export const sidewaysScroll = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
