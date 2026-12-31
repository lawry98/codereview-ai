import { EXPECTED, PRIVATE_MARKER } from "../fixtures.mjs";
import { allText, openStart, pathOf, submitUrl } from "../lib/ui.mjs";

const { refused } = EXPECTED;

/** The stream of a review as the server sends it, without what differs between any two runs. */
async function streamOf(app, url) {
  const response = await fetch(`${app.base}/api/review`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, mode: "single-agent", extras: true }),
  });
  const text = await response.text();
  const target = new URL(url).pathname.slice(1).replace("/pull/", "#");
  return {
    status: response.status,
    text: text
      .replaceAll(target, "<target>")
      .replace(/"runId":"[^"]*"/g, '"runId":""')
      .replace(/"ts":"[^"]*"/g, '"ts":""')
      .replace(/"(id|expiresAt)":"[A-Za-z0-9_:.-]{16,}"/g, '"$1":""')
      .replace(/"durationMs":\d+/g, '"durationMs":0'),
  };
}

export const REFUSALS = [
  {
    name: "Private repositories: refused as if they did not exist",
    async run({ check, newVisitor, app, fake }) {
      const answers = {};
      const streams = {};
      for (const [what, url] of Object.entries(refused)) {
        const { page } = await newVisitor();
        await openStart(page);
        const before = fake.state.requests.length;
        await submitUrl(page, url);
        const message = page.locator("main").getByRole("alert").filter({ hasText: /\S/ }).first();
        await message.waitFor();
        await page.waitForTimeout(300);
        answers[what] = (await message.innerText()).replace(/\s+/g, " ").trim();
        check.equal(`${what}: GitHub is asked once and no more`, fake.state.requests.length - before, 1);
        check.equal(`${what}: the address stays`, pathOf(page), "/");
        check(`${what}: nothing of the repository is on the page`, !(await allText(page)).includes(PRIVATE_MARKER));
        streams[what] = await streamOf(app, url);
        check(`${what}: nothing of it is in the answer`, !streams[what].text.includes(PRIVATE_MARKER));
        check(`${what}: the answer has no diff`, !/^event: source$/m.test(streams[what].text));
      }
      check("the message says what to do", /public/.test(answers.missing), answers.missing);
      for (const what of Object.keys(refused).filter((name) => name !== "missing")) {
        check.equal(`${what}: the visitor reads the same as for one that does not exist`, answers[what], answers.missing);
        check.equal(`${what}: the answer of the server is the same, too`, streams[what], streams.missing);
      }
    },
  },
];
