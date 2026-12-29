/** What can only be said about the whole run, and the size of the pages. */
import { FAKE_KEY_LINES, FAKE_TOKEN, PRIVATE_MARKER } from "../fixtures.mjs";
import { measureSizes } from "../size.mjs";

export const SERVER = [
  {
    name: "First-load JavaScript",
    async run({ check, app }) {
      for (const { route, kib, limit } of await measureSizes(app.base)) {
        check(`${route}: ${kib} KiB gzipped, at most ${limit}`, kib <= limit);
      }
    },
  },
  {
    name: "Server: nothing left this machine, and nothing private is in its log",
    async run({ check, app, fake }) {
      const { guard, refusedWrites, requests } = fake.state;
      check("the app asked the fake GitHub", requests.length > 0);
      check.equal("it tried to reach no other machine", [...new Set(guard.refused.map(({ host }) => host))], []);
      check.equal("it tried to write nothing to GitHub", refusedWrites, []);
      check.equal("it never sent a token", requests.filter(({ authorization }) => authorization).length, 0);
      const log = app.output.join("");
      check.equal("no key or private text is in its log", [FAKE_TOKEN, PRIVATE_MARKER, ...FAKE_KEY_LINES].filter((secret) => log.includes(secret)).length, 0);
    },
  },
];
