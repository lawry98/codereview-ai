/**
 * Bin entry of `codereview` (bundled to `dist/cli.mjs` by tsup, which adds the shebang). It only wires the process
 * to `runCli`: arguments, streams, environment and working directory, Ctrl-C as an abort signal (a second Ctrl-C
 * quits at once), and the exit code via `process.exitCode`, so buffered output is flushed before the process ends.
 */
import { EXIT_INTERRUPTED, EXIT_RUN_ERROR, runCli } from "./main";

const controller = new AbortController();

// Until `runCli` settles: should the event loop drain with the run still pending, the exit must not read as success.
process.exitCode = EXIT_RUN_ERROR;

process.on("SIGINT", () => {
  if (controller.signal.aborted) process.exit(EXIT_INTERRUPTED);
  process.stderr.write("\nCancelling the review (press Ctrl-C again to quit now)...\n");
  controller.abort();
});

// A closed pipe (`codereview ... | head`) is not an error worth a stack trace.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
});

runCli(process.argv.slice(2), {
  stdout: process.stdout,
  stderr: process.stderr,
  env: process.env,
  cwd: process.cwd(),
  signal: controller.signal,
}).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    // `runCli` never rejects; this is a last resort with a fixed message.
    process.stderr.write("codereview: an unexpected error occurred.\n");
    process.exitCode = EXIT_RUN_ERROR;
  },
);
