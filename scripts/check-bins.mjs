/**
 * Smoke check of the tsup bins (DECISIONS P5-plan-16). `npm run build:bins` runs it right after tsup, and
 * `npm run build` runs that after `next build`, so a failure here fails the build (and CI, and the Dockerfile).
 *
 * Plain Node, no dependencies, no network, no secrets: the bins run with a minimal environment (no AI keys, no
 * tokens, no Upstash, no NODE_OPTIONS), `SANDBOX_PROVIDER=off`, a `fetch` that always fails and a module hook that
 * reports any Next.js / React module loaded at run time. Checks:
 * 1. package.json `bin` maps `codereview` and `codereview-mcp` to the two bundles, which exist, start with the
 *    `#!/usr/bin/env node` shebang and are executable.
 * 2. No bundle file in dist/ imports or requires `next`, `react` or `react-dom` (or their subpaths) or contains
 *    bundled Next.js / React / app code. The scan relies on esbuild's unminified output: real imports sit on their
 *    own lines, while code inside strings (the bundled demo catalog has React examples) is one quoted line.
 * 3. `codereview --version` prints the package version, `--help` prints the usage, and
 *    `--demo <slug> --provider mock --json` exits 0 with one JSON report marked `simulated: true`.
 * 4. `codereview-mcp` with `AI_PROVIDER=mock` answers `initialize` and `tools/list` (exactly the three tools) with
 *    nothing but JSON-RPC lines on stdout, and exits 0 once stdin closes.
 */
import { spawn } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const SHEBANG = "#!/usr/bin/env node\n";
const TIMEOUT_MS = 30_000;
const DEMO_SLUG = "js-jwt-decode";
const MCP_TOOLS = ["get_run", "review_pr", "review_repo"];
const MCP_PROTOCOL_VERSION = "2025-06-18";

/** The two bins: package.json `bin` name, bundle, and the source entry esbuild names in a module comment. */
const BINS = [
  { name: "codereview", file: "dist/cli.mjs", entry: "src/cli/index.ts" },
  { name: "codereview-mcp", file: "dist/mcp-stdio.mjs", entry: "src/mcp/bin.ts" },
];

// --- Static checks -------------------------------------------------------------------------------------------------

const FORBIDDEN_SPECIFIER = String.raw`(?:next|react|react-dom)(?:/[^"'\x60\s]*)?`;
const FORBIDDEN_PATTERNS = [
  // Static imports and re-exports: esbuild hoists them, one per line.
  {
    what: "an import of Next.js/React",
    pattern: new RegExp(
      String.raw`^[ \t]*(?:import|export)\b[^\n]*?\bfrom\s*["']${FORBIDDEN_SPECIFIER}["']` +
        String.raw`|^[ \t]*import\s*["']${FORBIDDEN_SPECIFIER}["']`,
      "m",
    ),
  },
  // Dynamic imports and require calls (esbuild turns `require` into `__require` in ESM output).
  {
    what: "a dynamic import or require of Next.js/React",
    pattern: new RegExp(
      String.raw`(?<![\w$.])(?:__require|require|import)\s*\(\s*["'\x60]${FORBIDDEN_SPECIFIER}["'\x60]\s*\)`,
    ),
  },
  // Bundled package code: esbuild starts every bundled module with a `// <path>` comment.
  {
    what: "bundled Next.js/React code",
    pattern: /^\/\/ [^\n]*node_modules\/(?:next|react|react-dom|scheduler)\//m,
  },
  { what: "bundled web app code", pattern: /^\/\/ src\/(?:app|components|lib)\//m },
  { what: "Next.js/React runtime code", pattern: /next\/dist\/|__NEXT_|react\.transitional\.element/ },
];

async function listBundleFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listBundleFiles(path)));
    else if (/\.[cm]?js$/.test(entry.name)) files.push(path);
  }
  return files;
}

async function checkStatic() {
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  for (const bin of BINS) {
    if (pkg.bin?.[bin.name] !== bin.file) {
      fail(`package.json "bin" must map "${bin.name}" to "${bin.file}".`);
    }
    const path = join(ROOT, bin.file);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) fail(`${bin.file} is missing; tsup did not produce it.`);
    const text = await readFile(path, "utf8");
    if (!text.startsWith(SHEBANG)) fail(`${bin.file} does not start with "${SHEBANG.trim()}".`);
    if (process.platform !== "win32" && (info.mode & 0o111) === 0) fail(`${bin.file} is not executable.`);
    if (!text.includes(`\n// ${bin.entry}\n`)) {
      fail(
        `${bin.file} is not in tsup's unminified output format (no "// ${bin.entry}" module comment); ` +
          "the import scan relies on it.",
      );
    }
  }
  pass("package.json bin entries, shebangs and executable bits");

  const files = await listBundleFiles(DIST);
  for (const path of files) {
    const text = await readFile(path, "utf8");
    for (const { what, pattern } of FORBIDDEN_PATTERNS) {
      const match = pattern.exec(text);
      if (match) {
        const line = text.slice(0, match.index).split("\n").length;
        fail(
          `${relative(ROOT, path)} contains ${what} (line ${line}: ${match[0].trim().slice(0, 120)}). ` +
            "The bins must not pull Next.js, React or app code.",
        );
      }
    }
  }
  pass(`no Next.js/React/app code in ${files.map((path) => relative(ROOT, path)).join(", ")}`);
  return pkg;
}

// --- Running the bins ----------------------------------------------------------------------------------------------

const FORBIDDEN_MODULE_MARK = "check-bins: forbidden module loaded: ";

/** Preloaded into every bin run: reports Next.js/React modules as they resolve and turns off `fetch`. */
const GUARD_SOURCE = `
import { registerHooks } from "node:module";
const forbidden = /[\\\\/]node_modules[\\\\/](?:next|react|react-dom|scheduler)[\\\\/]/;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    if (forbidden.test(result.url)) process.stderr.write(${JSON.stringify(FORBIDDEN_MODULE_MARK)} + result.url + "\\n");
    return result;
  },
});
globalThis.fetch = async () => {
  throw new Error("check-bins: network access is disabled in the bin smoke check.");
};
`;
const GUARD_URL = `data:text/javascript,${encodeURIComponent(GUARD_SOURCE)}`;

/** Only what a Node process needs; everything else (keys, tokens, store URLs, NODE_OPTIONS) is left out. */
const KEPT_ENV = ["PATH", "HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP", "SystemRoot", "SYSTEMROOT", "windir"];

function childEnv(extra = {}) {
  const env = {};
  for (const name of KEPT_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
  return { ...env, SANDBOX_PROVIDER: "off", ...extra };
}

/** Bins still running; killed when a check fails so a stuck bin can never keep this script alive. */
const running = new Set();

function startBin(bin, args, extraEnv) {
  const child = spawn(process.execPath, ["--import", GUARD_URL, join(ROOT, bin.file), ...args], {
    cwd: tmpdir(),
    env: childEnv(extraEnv),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  running.add(child);
  const proc = { bin, args, child, stdout: "", stderr: "", onStdout: () => {} };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    proc.stdout += chunk;
    proc.onStdout();
  });
  child.stderr.on("data", (chunk) => {
    proc.stderr += chunk;
  });
  child.stdin.on("error", () => {}); // EPIPE when the bin has already exited; reported by the exit check.
  proc.exited = new Promise((resolve) => {
    child.on("error", (error) => resolve({ code: null, signal: null, error }));
    child.on("close", (code, signal) => resolve({ code, signal, error: null }));
  });
  void proc.exited.then(() => running.delete(child));
  return proc;
}

function describe(proc) {
  return `${proc.bin.name}${proc.args.length > 0 ? ` ${proc.args.join(" ")}` : ""}`;
}

function stderrTail(proc) {
  const lines = proc.stderr.trimEnd().split("\n").slice(-15).join("\n");
  return lines ? `\n--- stderr (last lines) ---\n${lines}` : "";
}

/** Waits for `promise`, killing the bin and failing after TIMEOUT_MS. */
async function within(proc, promise, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      proc.child.kill("SIGKILL");
      reject(new CheckError(`${describe(proc)}: ${what} took longer than ${TIMEOUT_MS / 1000} s.${stderrTail(proc)}`));
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function expectExit(proc, expectedCode) {
  const { code, signal, error } = await within(proc, proc.exited, "exiting");
  if (error) fail(`${describe(proc)} could not be started (${error.code ?? error.name}).`);
  checkRuntimeModules(proc);
  if (code !== expectedCode) {
    const how = signal ? `signal ${signal}` : `code ${code}`;
    fail(`${describe(proc)} exited with ${how}, expected ${expectedCode}.${stderrTail(proc)}`);
  }
}

/** The guard's report of a Next.js/React module loaded by the bin, as a failure message, or null. */
function runtimeModuleProblem(proc) {
  const line = proc.stderr.split("\n").find((entry) => entry.startsWith(FORBIDDEN_MODULE_MARK));
  return line
    ? `${describe(proc)} loaded Next.js/React at run time (${line.slice(FORBIDDEN_MODULE_MARK.length)}). ` +
        "The bins must not pull Next.js or React."
    : null;
}

function checkRuntimeModules(proc) {
  const problem = runtimeModuleProblem(proc);
  if (problem) fail(problem);
}

async function runToExit(bin, args) {
  const proc = startBin(bin, args, {});
  proc.child.stdin.end();
  await expectExit(proc, 0);
  return proc;
}

async function checkCli(pkg) {
  const [cli] = BINS;

  const version = await runToExit(cli, ["--version"]);
  if (version.stdout.trim() !== pkg.version) {
    fail(`codereview --version printed "${version.stdout.trim().slice(0, 80)}", expected "${pkg.version}".`);
  }
  pass(`codereview --version (${pkg.version})`);

  const help = await runToExit(cli, ["--help"]);
  if (!help.stdout.includes("Usage: codereview")) fail("codereview --help did not print the usage.");
  pass("codereview --help");

  const demo = await runToExit(cli, ["--demo", DEMO_SLUG, "--provider", "mock", "--json"]);
  let report;
  try {
    report = JSON.parse(demo.stdout);
  } catch {
    fail(`codereview --demo ${DEMO_SLUG} --json did not print exactly one JSON document on stdout.${stderrTail(demo)}`);
  }
  if (report?.status !== "done" || report.simulated !== true || report.provider !== "mock") {
    fail(
      `codereview --demo ${DEMO_SLUG} --json: expected a finished mock report with "simulated": true, got ` +
        `status=${report?.status} provider=${report?.provider} simulated=${report?.simulated}.`,
    );
  }
  const findings = report.findings?.length ?? 0;
  pass(`codereview --demo ${DEMO_SLUG} --provider mock --json (status done, simulated, ${findings} finding(s))`);
}

const NOT_JSON_RPC = "codereview-mcp wrote a line on stdout that is not JSON-RPC 2.0: ";

/** The JSON-RPC 2.0 message on one stdout line, or null when the line is anything else. */
function parseJsonRpc(line) {
  try {
    const message = JSON.parse(line);
    return message?.jsonrpc === "2.0" ? message : null;
  } catch {
    return null;
  }
}

async function checkMcpStdio() {
  const proc = startBin(BINS[1], [], { AI_PROVIDER: "mock" });
  const lines = () => proc.stdout.split("\n").slice(0, -1);
  const send = (message) => proc.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  /** Resolves with the parsed response to `id`; fails on a non-JSON-RPC stdout line or an early exit. */
  const response = (id) =>
    within(
      proc,
      new Promise((resolve, reject) => {
        const check = () => {
          for (const line of lines()) {
            const message = parseJsonRpc(line);
            if (!message) {
              reject(new CheckError(`${NOT_JSON_RPC}${line.slice(0, 120)}`));
              return;
            }
            if (message.id === id) {
              resolve(message);
              return;
            }
          }
        };
        proc.onStdout = check;
        void proc.exited.then(() => {
          const problem = runtimeModuleProblem(proc);
          reject(new CheckError(problem ?? `codereview-mcp exited before answering request ${id}.${stderrTail(proc)}`));
        });
        check();
      }),
      `answering request ${id}`,
    );

  send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "check-bins", version: "1.0.0" },
    },
  });
  const initialize = await response(1);
  if (!initialize.result?.serverInfo?.name || !initialize.result.capabilities?.tools) {
    const text = JSON.stringify(initialize).slice(0, 200);
    fail(`codereview-mcp: the initialize response has no serverInfo or tools capability: ${text}`);
  }

  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list", params: {} });
  const list = await response(2);
  const tools = (list.result?.tools ?? []).map((tool) => tool.name).sort();
  if (tools.join(",") !== MCP_TOOLS.join(",")) {
    fail(`codereview-mcp tools/list returned [${tools.join(", ")}], expected [${MCP_TOOLS.join(", ")}].`);
  }

  proc.child.stdin.end();
  await expectExit(proc, 0);
  for (const line of lines()) {
    if (!parseJsonRpc(line)) {
      fail(`${NOT_JSON_RPC}${line.slice(0, 120)}`);
    }
  }
  if (proc.stdout !== "" && !proc.stdout.endsWith("\n")) fail("codereview-mcp left a partial line on stdout.");
  pass(`codereview-mcp initialize + tools/list (${tools.join(", ")}), JSON-RPC only on stdout, exit 0 on stdin close`);
}

// --- Main ----------------------------------------------------------------------------------------------------------

class CheckError extends Error {}

function fail(message) {
  throw new CheckError(message);
}

function pass(message) {
  process.stdout.write(`check-bins: ok - ${message}\n`);
}

try {
  const pkg = await checkStatic();
  await checkCli(pkg);
  await checkMcpStdio();
  process.stdout.write("check-bins: all checks passed.\n");
} catch (error) {
  const message = error instanceof CheckError ? error.message : `unexpected error: ${error?.stack ?? error}`;
  process.stderr.write(`check-bins: FAILED - ${message}\n`);
  process.exitCode = 1;
} finally {
  for (const child of running) child.kill("SIGKILL");
}
