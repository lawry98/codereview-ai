import { DESKTOP, PHONE } from "../lib/browser.mjs";
import { openStart, sidewaysScroll } from "../lib/ui.mjs";

const SIMULATED_LINE = "Without your own key, results here are simulated.";
const options = (page) => page.getByRole("region", { name: "Run options" });

const LONG_NAME = "a-model-with-a-name-that-nobody-would-choose-but-somebody-can-set-2026-12-29-preview-with-more-words";

/** The app under test runs on the Mock provider, so what a real server says is tried with an answer made up here. */
const HEALTH = [
  {
    name: "a model without a sandbox",
    body: { status: "ok", simulated: false, model: "some-model-1", sandbox: { available: false, kind: null } },
    line: "This server runs some-model-1, no sandbox.",
  },
  {
    name: "a model with a Docker sandbox",
    body: { status: "ok", simulated: false, model: "some-model-1", sandbox: { available: true, kind: "docker" } },
    line: "This server runs some-model-1 and a Docker sandbox.",
  },
  {
    name: "a model whose sandbox is still being looked for",
    body: { status: "ok", simulated: false, model: "some-model-1", sandbox: { available: null, kind: null } },
    line: "This server runs some-model-1.",
  },
  {
    name: "a model with a very long name",
    body: { status: "ok", simulated: false, model: LONG_NAME, sandbox: { available: false, kind: null } },
    line: LONG_NAME,
  },
  {
    name: "a server with a wrong setting",
    body: { status: "degraded", simulated: null, model: null, sandbox: null, error: "ANTHROPIC_API_KEY is missing" },
    line: null,
  },
];

export const START = [
  {
    name: "Start page: the line about this server",
    async run({ check, newVisitor }) {
      const { page, problems } = await newVisitor();
      await openStart(page);
      await check.eventually("the Mock server says that results are simulated", () => options(page).getByText(SIMULATED_LINE).count(), 1);
      check.equal("no problems in the browser", problems, []);

      const cases = HEALTH.flatMap((entry) => [
        { ...entry, viewport: DESKTOP },
        { ...entry, viewport: PHONE, name: `${entry.name}, on a phone` },
      ]);
      for (const { name, body, line, viewport } of cases) {
        const { page: other } = await newVisitor({ viewport });
        let answer;
        const asked = new Promise((resolve) => (answer = resolve));
        await other.route("**/api/health", async (route) => {
          await asked;
          await route.fulfill({ json: body });
        });
        await openStart(other);
        const height = () => options(other).evaluate((element) => element.getBoundingClientRect().height);
        const before = await height();
        const answered = other.waitForResponse("**/api/health");
        answer();
        await answered;
        const text = async () => ((await options(other).textContent()) ?? "").replace(/\s+/g, " ");
        if (line === null) {
          await other.waitForTimeout(300);
          check(`${name}: says nothing`, !/This server|results here are simulated|ANTHROPIC/.test(await text()), await text());
        } else {
          await check.eventually(`${name}: "${line}"`, async () => (await text()).includes(line), true);
        }
        check.equal(`${name}: nothing below it moves`, await height(), before);
        check(`${name}: no sideways scrolling`, (await sidewaysScroll(other)) <= 0);
      }
    },
  },
];
