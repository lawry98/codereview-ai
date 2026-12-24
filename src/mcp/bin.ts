/**
 * Bin entry of `codereview-mcp` (bundled to `dist/mcp-stdio.mjs` by tsup, which adds the shebang). It only wires the
 * process to `startStdioServer`: stdin/stdout/stderr and the environment; SIGINT and SIGTERM close the server (a
 * second signal quits at once); a startup failure exits with code 1 (`startStdioServer` already said why on stderr).
 */
import { startStdioServer } from "./stdio";

/** After shutdown, the longest wait for aborted runs to unwind before the process exits anyway. */
const EXIT_GRACE_MS = 3_000;

// Diagnostics are best-effort: a closed stderr must not crash the server.
process.stderr.on("error", () => {});

startStdioServer({
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  env: process.env,
  // Until the process exits, `console` keeps writing to stderr: late output of aborted runs never reaches stdout.
  keepConsoleRouted: true,
}).then(
  (server) => {
    let stopping = false;
    const stop = () => {
      if (stopping) process.exit(1);
      stopping = true;
      void server.close();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    void server.closed.then(() => {
      process.exitCode = 0;
      setTimeout(() => process.exit(), EXIT_GRACE_MS).unref();
    });
  },
  () => {
    process.exitCode = 1;
  },
);
