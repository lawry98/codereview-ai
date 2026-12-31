/** Signing in and out: every way it can go, and that nothing stays behind. */
import { reviewsOf } from "../lib/people-context.mjs";
import { allText, goBack, pathOf } from "../lib/ui.mjs";

/** In the header. It leads to the page that says what signing in is for. */
export const signInLink = (page) => page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true });
/** On that page: leads to GitHub. */
const goToGitHub = (page) => page.locator("main").getByRole("button", { name: "Sign in with GitHub" }).click();
export const accountButton = (page, login = "octocat") => page.getByRole("banner").getByRole("button", { name: `Account, ${login}` });
const authorize = (page, login) => page.getByRole("link", { name: `Authorize as ${login}` }).click();
const reason = (page) => page.locator("main").getByRole("alert").filter({ hasText: /\S/ }).first();

const cookiesOf = async (context) => Object.fromEntries((await context.cookies()).filter(({ domain }) => domain === "127.0.0.1").map((cookie) => [cookie.name, cookie]));

/**
 * Writes down, frame by frame for a second after a page is shown, which of `words` can be read on it. The record is in the
 * storage of the tab: a page that comes back out of the cache may load itself anew, and must not take it along.
 */
const watchForWords = (page, words) =>
  page.addInitScript((list) => {
    addEventListener("pageshow", ({ persisted }) => {
      const until = performance.now() + 1_000;
      const write = (word) => {
        const record = JSON.parse(sessionStorage.getItem("e2e-seen") ?? "[]");
        if (!record.some((entry) => entry.word === word && entry.persisted === persisted)) record.push({ persisted, word });
        sessionStorage.setItem("e2e-seen", JSON.stringify(record));
      };
      write("(shown)");
      const look = () => {
        for (const word of list) if (document.body?.innerText.includes(word)) write(word);
        if (performance.now() < until) requestAnimationFrame(look);
      };
      look();
    });
  }, words);

/** What was seen since the last call. `fromCache`: whether the browser has brought a page back as it was. */
async function wordsSeen(page) {
  const record = await page.evaluate(() => {
    const seen = JSON.parse(sessionStorage.getItem("e2e-seen") ?? "[]");
    sessionStorage.removeItem("e2e-seen");
    return seen;
  });
  return {
    fromCache: record.some(({ persisted }) => persisted),
    words: [...new Set(record.map(({ word }) => word))].filter((word) => word !== "(shown)").sort(),
  };
}

export const SIGN_IN = [
  {
    name: "Sign-in: from the page that is open, and back to it",
    async run({ check, people }) {
      await people.fresh();
      const { page, context, problems } = await people.visitor();
      const start = "/r/demo-ts-sql-injection?from=here#f1";
      await page.goto(start, { waitUntil: "networkidle" });
      await signInLink(page).click();
      await page.waitForURL("**/sign-in?**");
      check("before GitHub asks, the page says what is kept", (await page.locator("main").innerText()).includes("What this site keeps when you sign in"));
      await goToGitHub(page);
      await page.waitForURL("https://github.com/login/oauth/authorize**");
      const asked = new URL(page.url()).searchParams;
      check.equal("GitHub is asked with PKCE, and for no scope", [asked.get("code_challenge_method"), asked.get("scope")], ["S256", null]);
      await authorize(page, "octocat");
      await check.eventually("the same page is open again", () => pathOf(page), start);
      await accountButton(page).waitFor();
      check("the header has the name", true);
      for (const name of ["Reviews", "Pull requests"]) {
        check.equal(`and a link to ${name}`, await page.getByRole("banner").getByRole("link", { name, exact: true }).count(), 1);
      }

      const { cr_session: session, cr_signed_in: hint } = await cookiesOf(context);
      check.equal("the session is out of reach for scripts", [session?.httpOnly, session?.sameSite], [true, "Lax"]);
      check.equal("the other cookie says nothing but yes", hint?.value, "1");
      check.equal("no other cookie is left", Object.keys(await cookiesOf(context)).filter((name) => /oauth/.test(name)), []);
      const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]));
      const visible = `${kept} ${await page.content()} ${await (await context.request.get("/api/auth/session")).text()}`;
      check.equal("no token or secret has reached the browser", people.secrets().filter((secret) => visible.includes(secret)).length, 0);
      check.equal("nor is one readable in the store", people.secrets().filter((secret) => people.upstash.dump().includes(secret)).length, 0);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Sign-in: refused, broken off, or too late",
    async run({ check, people }) {
      await people.fresh();
      const { page, context } = await people.visitor();
      const signedOut = async (label) => check.equal(`${label}: nobody is signed in`, (await cookiesOf(context)).cr_session, undefined);
      const begin = async () => {
        await page.goto("/evals", { waitUntil: "networkidle" });
        await signInLink(page).click();
        await page.waitForURL("**/sign-in?**");
        await goToGitHub(page);
        await page.waitForURL("https://github.com/login/oauth/authorize**");
        return new URL(page.url()).searchParams;
      };

      await begin();
      await page.getByRole("link", { name: "Cancel" }).click();
      await check.eventually("cancelled: it says so", () => reason(page).innerText(), "You did not allow access on GitHub, so you are not signed in.");
      check.equal("cancelled: so does the tab", await page.title(), "Not signed in");
      await signedOut("cancelled");
      await goToGitHub(page);
      await authorize(page, "octocat");
      await check.eventually("cancelled: a second try leads to the page it began on", () => pathOf(page), "/evals");
      await context.clearCookies();

      const asked = await begin();
      await page.goto(`/api/auth/github/callback?code=made-up&state=${"x".repeat(43)}`);
      await check.eventually("wrong state: it says that it did not work", () => reason(page).innerText(), "GitHub did not complete the sign-in. Try again.");
      await signedOut("wrong state");
      await page.goto(`/api/auth/github/callback?code=made-up&state=${asked.get("state")}`);
      await check.eventually("a second answer to one request: too late", () => reason(page).innerText(), "That took too long. Try again.");
      await signedOut("second answer");

      await begin();
      people.set("down");
      await authorize(page, "mira-k");
      await check.eventually("GitHub is down: it says that it did not work", () => reason(page).innerText(), "GitHub did not complete the sign-in. Try again.");
      await signedOut("GitHub is down");
      people.unset("down");

      await page.goto("/sign-in?reason=<b>made up</b>&returnTo=//evil.example");
      check.equal("an unknown reason is not repeated", await page.locator("main").getByText("made up").count(), 0);
      await goToGitHub(page);
      await authorize(page, "octocat");
      await check.eventually("nobody is sent to another site", () => page.url(), `${people.base}/`);
    },
  },
  {
    name: "Sign out: Back shows nothing private",
    async run({ check, people }) {
      const headerLink = (page, name) => page.getByRole("banner").getByRole("link", { name, exact: true });
      const firstReview = (page) => page.locator("main li").filter({ has: page.locator("time") }).first().getByRole("link").first();
      const openNote = async (page) => {
        await page.getByRole("button", { name: "Post to pull request" }).waitFor();
        await page.locator('aside li[data-finding-id="f1"] a').click();
        await page.locator("section#f1").getByRole("heading", { name: "Your notes" }).waitFor();
      };
      const list = { words: ["Rotate refresh tokens", "projects-api"], ready: (page) => page.getByText("Rotate refresh tokens").first().waitFor() };
      const notes = { words: ["Post to pull request", "Your notes"], ready: openNote };
      /**
       * The browser keeps a page for Back only when the server lets it. It does for the start page, and so for everything
       * that somebody has gone on to from there without a new page being loaded: that is where private text could come back.
       */
      const ways = [
        { name: "the list, opened by its address", ...list, kept: false, open: (page) => page.goto("/reviews") },
        { name: "a review, opened by its address", ...notes, kept: false, open: async (page, runId) => page.goto(`/r/${runId}`) },
        {
          name: "the list, from the start page",
          ...list,
          kept: true,
          async open(page) {
            await page.goto("/", { waitUntil: "networkidle" });
            await headerLink(page, "Reviews").click();
          },
        },
        {
          name: "a review, from the start page",
          ...notes,
          kept: true,
          async open(page) {
            await page.goto("/", { waitUntil: "networkidle" });
            await headerLink(page, "Reviews").click();
            await firstReview(page).click();
          },
        },
        {
          name: "the pull requests, from the start page",
          words: ["Page the list of projects", "projects-api"],
          kept: true,
          ready: (page) => page.getByText("Page the list of projects").first().waitFor(),
          async open(page) {
            await page.goto("/", { waitUntil: "networkidle" });
            await headerLink(page, "Pull requests").click();
          },
        },
      ];

      for (const { name, words, kept, open, ready } of ways) {
        await people.fresh();
        const { page, context, problems } = await people.visitor({ as: "octocat" });
        await watchForWords(page, words);
        const [{ runId }] = await reviewsOf(await people.client("octocat"));
        await open(page, runId);
        await ready(page);
        check.equal(`${name}: it is on the screen while signed in`, await page.evaluate((list) => list.filter((word) => !document.body.innerText.includes(word)), words), []);

        const before = people.liveTokens("octocat").length;
        await accountButton(page).click();
        await page.getByRole("menuitem", { name: "Sign out" }).click();
        await page.waitForURL(`${people.base}/`);
        await signInLink(page).waitFor();
        check.equal(`${name}: the session is gone`, (await cookiesOf(context)).cr_session, undefined);
        check.equal(`${name}: its access on GitHub has ended`, before - people.liveTokens("octocat").length, 1);

        await page.waitForTimeout(1_000);
        await wordsSeen(page);
        await goBack(page);
        await page.waitForTimeout(1_500);
        check.equal(`${name}: Back shows none of it, not for one frame`, await wordsSeen(page), { fromCache: kept, words: [] });
        check.equal(`${name}: no problems in the browser`, problems, []);
        await context.close();
      }
    },
  },
  {
    name: "Signed out on another device: Back drops what was private",
    async run({ check, people }) {
      await people.fresh();
      const { page } = await people.visitor({ as: "octocat" });
      await page.goto("/", { waitUntil: "networkidle" });
      await page.getByRole("banner").getByRole("link", { name: "Reviews", exact: true }).click();
      await page.getByText("Rotate refresh tokens").first().waitFor();
      await page.goto("/evals", { waitUntil: "networkidle" });
      const elsewhere = await people.client("octocat");
      check.equal("the other device signs out everywhere", (await elsewhere("POST", "/api/auth/sign-out", { json: { everywhere: true } })).status, 200);

      await goBack(page);
      await check.eventually("Back: the page asks for a sign-in", async () => /Sign in/.test(await page.locator("main").innerText()), true);
      check("and nothing private is left on it", !(await allText(page)).includes("projects-api"));
    },
  },
  {
    name: "Sign out everywhere",
    async run({ check, people }) {
      await people.fresh();
      const [{ page }, { page: phone }] = [await people.visitor({ as: "octocat" }), await people.visitor({ as: "octocat" })];
      const { page: mira } = await people.visitor({ as: "mira-k" });
      await page.goto("/settings", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Sign out everywhere" }).click();
      await check.eventually("this browser is signed out", () => pathOf(page), "/");
      await phone.goto("/reviews", { waitUntil: "networkidle" });
      await check.eventually("so is the other one", () => phone.locator("main").getByRole("button", { name: "Sign in with GitHub" }).count(), 1);
      check("without a private word", !(await allText(phone)).includes("projects-api"));
      check.equal("the access on GitHub has ended", people.liveTokens("octocat").length, 0);
      check.equal("no session of this account is left in the store", people.upstash.keys().filter((key) => key.startsWith("acct:583231:sessions")), []);
      await mira.goto("/reviews", { waitUntil: "networkidle" });
      await check.eventually("somebody else stays signed in", () => accountButton(mira, "mira-k").count(), 1);

      people.set("revoke-fails");
      const { page: again } = await people.visitor({ as: "octocat" });
      await again.goto("/settings", { waitUntil: "networkidle" });
      await again.getByRole("button", { name: "Sign out everywhere" }).click();
      await again.getByRole("heading", { name: "You are signed out" }).waitFor();
      const main = await again.locator("main").innerText();
      check("GitHub did not confirm: the page says so", main.includes("GitHub did not confirm that access has ended. You can end it on GitHub."), main);
      check.equal("and leads to the place for it", await again.locator("main").getByRole("link", { name: /Open GitHub settings/ }).getAttribute("href"), "https://github.com/settings/apps/authorizations");
    },
  },
  {
    name: "Two accounts do not see each other",
    async run({ check, people }) {
      await people.fresh();
      const [octocat, mira, nobody] = [await people.client("octocat"), await people.client("mira-k"), await people.client(null)];
      const [own, hers] = [await reviewsOf(octocat), await reviewsOf(mira)];
      check.equal("each has the own list", [own.length, hers.length], [27, 2]);
      check.equal("no review is in both", own.filter(({ runId }) => hers.some((review) => review.runId === runId)), []);

      const { runId } = own[0];
      const unknown = "A".repeat(22);
      const attempts = [
        ["GET", (run) => `/api/account/runs/${run}`],
        ["DELETE", (run) => `/api/account/runs/${run}`],
        ["PUT", (run) => `/api/account/runs/${run}/findings/f1/status`, { status: "resolved" }],
        ["POST", (run) => `/api/account/runs/${run}/findings/f1/comments`, { text: "Not mine" }],
        ["POST", (run) => `/api/account/runs/${run}/post/preview`, { findingIds: ["f1"], placement: "inline" }],
        ["POST", (run) => `/api/account/runs/${run}/post`, { previewId: "B".repeat(22), contentHash: "0".repeat(64) }],
      ];
      const before = people.upstash.dump();
      for (const [method, path, json] of attempts) {
        const [foreign, missing, stranger] = [await mira(method, path(runId), { json }), await mira(method, path(unknown), { json }), await nobody(method, path(runId), { json })];
        const label = `${method} ${path("<run>")}`;
        check.equal(`${label}: another person's review answers like one that does not exist`, [foreign.status, foreign.text], [missing.status, missing.text]);
        check.equal(`${label}: signed out, 401`, stranger.status, 401);
        if (method !== "GET") check.equal(`${label}: refused from another site`, (await octocat(method, path(runId), { json, origin: "https://evil.example" })).status, 403);
      }
      const withoutCounters = (dump) => JSON.stringify(JSON.parse(dump).filter(([key]) => !/^(rl:|sess:|acct:\d+:(sessions|epoch))/.test(key)));
      check("none of these tries has changed anything", withoutCounters(people.upstash.dump()) === withoutCounters(before));

      const { page } = await people.visitor({ as: "mira-k" });
      await page.goto(`/r/${runId}`, { waitUntil: "networkidle" });
      await accountButton(page, "mira-k").waitFor();
      const text = await allText(page);
      for (const word of ["Your notes", "Post to pull request", "Asked the team", "Resolved", "Dismissed"]) check(`on the share link, she does not see "${word}"`, !text.includes(word));
    },
  },
];
