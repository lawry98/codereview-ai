/** The pass and fail list of a run. A failed check does not end its scenario; an error does, and counts as a failure. */
import { writeFile } from "node:fs/promises";

const POLL_MS = 100;
export const WAIT_MS = 15_000;

const firstLine = (error) => String(error?.message ?? error).split("\n")[0];

export function createReport({ verbose = false } = {}) {
  const scenarios = [];

  async function run(name, body) {
    const scenario = { name, checks: [], skipped: [], ms: 0 };
    scenarios.push(scenario);
    const add = (label, ok, detail) => scenario.checks.push({ label, ok, ...(ok || detail === undefined ? null : { detail }) });

    /** `check("what must hold", condition, "what was there instead")` */
    const check = (label, ok, detail) => {
      add(label, Boolean(ok), detail === undefined ? undefined : String(detail));
      return Boolean(ok);
    };
    /** The two values are the same, compared as JSON. */
    check.equal = (label, actual, expected) => {
      const [got, wanted] = [JSON.stringify(actual), JSON.stringify(expected)];
      return check(label, got === wanted, `expected ${wanted}, got ${got}`);
    };
    /** Asks again and again until `read` gives the expected value. */
    check.eventually = async (label, read, expected, timeoutMs = WAIT_MS) => {
      const wanted = JSON.stringify(expected);
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        let got;
        try {
          got = JSON.stringify(await read());
        } catch (error) {
          got = `error: ${firstLine(error)}`;
        }
        if (got === wanted) return check(label, true);
        if (Date.now() > deadline) return check(label, false, `expected ${wanted}, got ${got}`);
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    };
    check.skip = (label, reason) => scenario.skipped.push({ label, reason });

    const start = Date.now();
    try {
      await body(check);
    } catch (error) {
      add("runs to its end", false, firstLine(error));
      if (verbose) console.error(error);
    }
    scenario.ms = Date.now() - start;
    print(scenario);
    return scenario;
  }

  function print({ name, checks, skipped, ms }) {
    const failed = checks.filter(({ ok }) => !ok);
    console.log(`${failed.length === 0 ? "pass" : "FAIL"}  ${name} (${checks.length - failed.length} of ${checks.length}, ${(ms / 1000).toFixed(1)} s)`);
    for (const { label, ok, detail } of verbose ? checks : failed) {
      console.log(`      ${ok ? "ok  " : "FAIL"} ${label}${detail === undefined ? "" : `\n           ${detail}`}`);
    }
    for (const { label, reason } of skipped) console.log(`      skip ${label}: ${reason}`);
  }

  return {
    run,
    /** Prints the last line and says whether everything passed. */
    finish() {
      const checks = scenarios.flatMap((scenario) => scenario.checks);
      const failed = checks.filter(({ ok }) => !ok).length;
      const skipped = scenarios.flatMap((scenario) => scenario.skipped).length;
      const note = skipped === 0 ? "" : `, ${skipped} skipped`;
      console.log(`\n${scenarios.length} scenarios, ${checks.length} checks: ${checks.length - failed} passed, ${failed} failed${note}`);
      return failed === 0 && checks.length > 0;
    },
    save: (file) => writeFile(file, `${JSON.stringify({ scenarios }, null, 2)}\n`),
  };
}
