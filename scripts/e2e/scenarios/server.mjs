/** What can only be said about the whole run, and the size of the pages. */
import { FAKE_KEY_LINES, FAKE_TOKEN, PRIVATE_MARKER } from "../fixtures.mjs";
import { ACCOUNT_SIZE_LIMITS_KIB, measureSizes } from "../size.mjs";

export const SERVER = [
  {
    name: "First-load JavaScript",
    async run({ check, app, people }) {
      for (const { route, kib, limit } of await measureSizes(app.base)) {
        check(`${route}: ${kib} KiB gzipped, at most ${limit}`, kib <= limit);
      }
      await people.fresh("one");
      const cookie = await people.cookieOf("octocat");
      for (const { route, kib, limit } of await measureSizes(people.base, { limits: ACCOUNT_SIZE_LIMITS_KIB, cookie })) {
        check(`${route}, signed in: ${kib} KiB gzipped, at most ${limit}`, kib <= limit);
      }
    },
  },
  {
    name: "Server: nothing left this machine, and nothing private is in its log",
    async run({ check, app, people, fake }) {
      const { guard, refusedWrites, unknownReads, requests } = fake.state;
      check("the app asked the fake GitHub", requests.length > 0);
      check.equal("it tried to reach no other machine", [...new Set(guard.refused.map(({ host }) => host))], []);
      check.equal("it tried to write nothing else to GitHub", refusedWrites, []);
      check.equal("it asked for nothing that the fake does not know", [...new Set(unknownReads)], []);
      check.equal("it never sent a token that nobody issued, or that had ended", requests.filter(({ authorization }) => authorization === "unknown").map(({ method, path }) => `${method} ${path}`), []);
      const log = app.output.join("") + people.app.output.join("");
      const secrets = [FAKE_TOKEN, PRIVATE_MARKER, ...FAKE_KEY_LINES, ...people.secrets()];
      check.equal("no key, token or private text is in its log", secrets.filter((secret) => log.includes(secret)).length, 0);
      check.equal("nor a name, a comment or a title", ["octocat", "zebra-crossing", "Rotate refresh"].filter((word) => log.includes(word)), []);
    },
  },
];
