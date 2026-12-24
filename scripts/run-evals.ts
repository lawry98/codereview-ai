/**
 * Runs the eval suite (`npm run eval [-- [--live] [--mode single-agent|multi-agent] [--case <id>]...]`); see
 * `src/core/evals/cli.ts` and `--help`.
 *
 * Default: the Mock provider (simulated, no key, no cost; written to the gitignored evals/local/). `--live` uses the
 * configured provider and spends real tokens, capped by EVAL_BUDGET_USD (default 10). `--mode multi-agent` reviews
 * each case with the specialists and the verifier (sandbox off) instead of the single agent (the default); an invalid
 * mode exits 1 before anything runs. Ctrl-C aborts the case in progress, skips the rest and writes partial results
 * (exit 2); a second Ctrl-C quits at once without writing.
 *
 * Node's built-in fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set (Node >= 22.21): behind a proxy, run
 * `NODE_USE_ENV_PROXY=1 npm run eval -- --live`.
 */
import { runEvalCommand } from "../src/core/evals/cli";

const controller = new AbortController();
process.once("SIGINT", () => {
  process.stderr.write("Stopping: skipping the rest of the suite and writing partial results (Ctrl-C again to quit).\n");
  controller.abort();
  process.once("SIGINT", () => process.exit(130));
});

runEvalCommand({
  argv: process.argv.slice(2),
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
  signal: controller.signal,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);
