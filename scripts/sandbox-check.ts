/**
 * Checks whether sandbox proofs can run here (`npm run sandbox:check [-- --smoke]`); see `src/core/sandbox/check.ts`
 * and `--help`.
 *
 * Without flags it only reports the `SANDBOX_PROVIDER` setting and what detection found (needs no secret). `--smoke`
 * starts one sandbox per runtime and runs a fixed failing test, its fix and isolation probes: for humans verifying an
 * adapter, never in tests or CI (with SANDBOX_PROVIDER=vercel it is billed to the Vercel team). Exit codes: 0 all
 * checks passed (without --smoke: available), 1 a check failed, 2 no sandbox available. Ctrl-C disposes the sandbox
 * in use and exits 1; a second Ctrl-C quits at once.
 */
import { runSandboxCheckCommand } from "../src/core/sandbox/check";

const controller = new AbortController();
process.once("SIGINT", () => {
  process.stderr.write("Stopping: disposing the sandbox in use (Ctrl-C again to quit).\n");
  controller.abort();
  process.once("SIGINT", () => process.exit(130));
});

runSandboxCheckCommand({
  argv: process.argv.slice(2),
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
  signal: controller.signal,
}).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    // Never print the error itself: it could carry SDK or daemon text.
    process.stderr.write("The sandbox check failed unexpectedly.\n");
    process.exitCode = 1;
  },
);
