/** The histories that an account can be given, made by `seed.ts` and loaded into the fake Upstash at any time. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { USERS } from "../accounts.mjs";
import { ROOT } from "./app.mjs";
import { serverEnv, SetupError, StepError } from "./env.mjs";

/** `other` is a small one for a second person: its runs are in no other state. */
export const HISTORY_STATES = ["none", "one", "week", "typical", "full", "simulated", "other"];

const HERE = fileURLToPath(new URL("..", import.meta.url));
/** Dates are counted back from when a file was made, so an old one is made again. */
const MAX_AGE_MS = 2 * 3_600_000;

/** Makes the histories, or with `reuse` takes those of a run a short time ago. */
export async function makeSeeds(space, fake, { reuse = false } = {}) {
  const file = path.join(space.dir, "seeds.json");
  if (reuse && existsSync(file)) {
    const made = JSON.parse(await readFile(file, "utf8"));
    if (Date.now() - made.madeAt < MAX_AGE_MS) return made;
  }
  const env = serverEnv({ home: space.home, preload: path.join(HERE, "preload.mjs"), guardUrl: fake.apiUrl });
  try {
    await promisify(execFile)(process.execPath, ["--import", "tsx", path.join(HERE, "seed.ts"), file], { cwd: ROOT, env, timeout: 120_000 });
  } catch (error) {
    throw new StepError(`the histories could not be made:\n${String(error.stderr || error.message).trim().split("\n").slice(-20).join("\n")}`);
  }
  return JSON.parse(await readFile(file, "utf8"));
}

/** Gives accounts their reviews and notes. Who is signed in stays signed in. */
export function createHistories(upstash, { accountId, seeds }) {
  return {
    async set(login, state) {
      if (USERS[login] === undefined) throw new SetupError(`there is no ${login}: ${Object.keys(USERS).join(", ")}`);
      if (seeds[state] === undefined) throw new SetupError(`there is no history ${state}: ${HISTORY_STATES.join(", ")}`);
      const own = `acct:${USERS[login].id}:`;
      const [flat] = await upstash.run([["HGETALL", `${own}runs`]]);
      const runs = new Set((flat ?? []).filter((_, index) => index % 2 === 0).map((id) => `run:${id}`));
      const stays = new Set([`${own}epoch`, `${own}sessions`]);
      await upstash.forget((key) => runs.has(key) || (key.startsWith(own) && !stays.has(key)));
      await upstash.load(seeds[state].map((record) => ({ ...record, key: record.key.replace(`acct:${accountId}:`, own) })));
    },
  };
}
