/**
 * Demo recorder (`npm run demo:gif`; DECISIONS P6-plan-01..07): turns the bundled Mock recording
 * `demo-ts-sql-injection` into `docs/demo.gif`, records silent footage of the start page, the multi-agent replay and
 * `/evals` into `docs/video/*.webm`, and refreshes `docs/screenshot.png`. Every frame is a Mock (simulated) run and
 * carries an injected caption saying so.
 *
 * Never part of the build, the gate, `npm test` or CI: it needs a browser and ffmpeg, which CI does not install.
 *
 * Steps:
 * 1. Prerequisites: Playwright from its preinstalled global install through `createRequire` (CommonJS resolution
 *    honours `NODE_PATH`; it is not a project dependency, and this script never runs `playwright install` or downloads
 *    anything), its Chromium executable, and `ffmpeg` / `ffprobe` on PATH. `--check` stops here.
 * 2. `next build` (unless `--skip-build`), then `next start` on a free port bound to 127.0.0.1, as a detached child in
 *    its own process group, with every secret-bearing variable blanked (blank values also stop Next.js from filling
 *    them from local `.env` files, and the app reads them as unset), `AI_PROVIDER=mock` and `SANDBOX_PROVIDER=off`.
 *    The whole process group (`next start` runs the server in a child process) is stopped with SIGTERM, then SIGKILL,
 *    in `finally` and on SIGINT / SIGTERM.
 * 3. Headless Chromium visits only `http://localhost:<port>` (any other request is aborted), one context per clip at
 *    1280x800. Each clip is recorded with `page.screencast` once the page and its caption are on screen, so no frame
 *    is blank or unlabelled. Per clip the script logs its duration and the offsets of its marks (for the shot list).
 * 4. ffmpeg cuts the GIF from the replay clip (two-pass palette, budget < 8,000,000 bytes with a fixed fallback
 *    ladder), written to a temporary file and renamed, so a failed run never leaves a broken GIF.
 *
 * Exit codes: 0 ok; 1 a step failed (including a GIF over budget); 2 missing prerequisite or usage error.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const BUILD_ID = path.join(ROOT, ".next", "BUILD_ID");

const VIEWPORT = { width: 1280, height: 800 };
const CAPTION = "Simulated: Mock provider, no AI model was called";
const REPLAY_PATH = "/r/demo-ts-sql-injection";

const OUT_GIF = "docs/demo.gif";
const OUT_SCREENSHOT = "docs/screenshot.png";
const OUT_VIDEO_DIR = "docs/video";

/** Decimal bytes (stricter than 8 MiB): one unambiguous number for this script and the docs guard test. */
const GIF_BUDGET_BYTES = 8_000_000;
/** Fixed fallback ladder: the first rung whose GIF fits the budget wins; none fits -> exit 1. */
const GIF_LADDER = [
  { width: 960, fps: 10 },
  { width: 800, fps: 10 },
  { width: 800, fps: 8 },
  { width: 720, fps: 8 },
];
const GIF_MIN_SECONDS = 12;
const GIF_MAX_SECONDS = 25;
/** A replay clip longer than GIF_MAX_SECONDS is sped up by a fixed factor (quarter steps) to about this length. */
const GIF_TARGET_SECONDS = 20;
/** The three clips are committed only when they total at most this many bytes; otherwise `/docs/video/` is ignored. */
const FOOTAGE_BUDGET_BYTES = 20_000_000;

const HEALTH_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 10_000;
const STEP_TIMEOUT_MS = 90_000;

const LOG_PREFIX = "[demo:gif]";

const USAGE = `Usage: npm run demo:gif -- [options]

Records docs/demo.gif (the multi-agent replay of the bundled Mock recording demo-ts-sql-injection), silent footage
in docs/video/ (01-home.webm, 02-replay-multi-agent.webm, 03-evals.webm) and docs/screenshot.png. Every frame is
simulated and labelled "${CAPTION}".

Builds the app (next build), starts it on a free localhost port with secrets removed and AI_PROVIDER=mock, records
with the preinstalled Playwright Chromium and converts with ffmpeg. Never run by CI, the gate or tests.

Options:
  --skip-build   reuse the existing .next build (error if .next/BUILD_ID is missing)
  --port <n>     port for next start (default: a free port)
  --no-footage   write only the GIF and the screenshot (docs/video/ is left as it is)
  --check        check the prerequisites (Playwright, its Chromium, ffmpeg, ffprobe) and exit
  --help         print this help

Exit codes: 0 ok; 1 a step failed (including a GIF over budget); 2 missing prerequisite or usage error.`;

// --- Errors, logging ---------------------------------------------------------------------------------------------

/** A missing prerequisite or a usage error: exit 2. */
class SetupError extends Error {}
/** A step that failed: exit 1. */
class StepError extends Error {}

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

function warn(message) {
  console.warn(`${LOG_PREFIX} warning: ${message}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const seconds = (value) => `${value.toFixed(1)} s`;
const bytes = (value) => `${value.toLocaleString("en-US")} bytes`;

// --- Arguments ---------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const options = { help: false, check: false, skipBuild: false, footage: true, port: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--check") options.check = true;
    else if (arg === "--skip-build") options.skipBuild = true;
    else if (arg === "--no-footage") options.footage = false;
    else if (arg === "--port" || arg.startsWith("--port=")) {
      const value = arg === "--port" ? argv[(index += 1)] : arg.slice("--port=".length);
      const port = Number(value);
      if (value === undefined || !/^\d+$/.test(value) || port < 1 || port > 65_535) {
        throw new SetupError(`--port needs a port number between 1 and 65535 (got ${value ?? "nothing"})`);
      }
      options.port = port;
    } else {
      throw new SetupError(`unknown option ${arg} (see --help)`);
    }
  }
  return options;
}

// --- Prerequisites -----------------------------------------------------------------------------------------------

/** Runs a command and resolves with its stdout; rejects with the stderr tail on failure. */
function run(command, args, { cwd = ROOT, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || error.message).trim().split("\n").slice(-15).join("\n");
        reject(new StepError(`${path.basename(command)} ${args.slice(0, 3).join(" ")}... failed:\n${detail}`));
      } else {
        resolve(String(stdout));
      }
    });
  });
}

async function toolVersion(command) {
  try {
    const out = await run(command, ["-hide_banner", "-version"]);
    return out.split("\n")[0].trim();
  } catch {
    return null;
  }
}

/**
 * Loads Playwright the only way that finds the global install here: CommonJS resolution (it honours `NODE_PATH`);
 * an ESM `import("playwright")` does not. Never installs anything.
 */
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  let entry;
  try {
    entry = require.resolve("playwright");
  } catch {
    throw new SetupError(
      "Playwright is not installed where Node can find it (looked up through NODE_PATH). It is not a project " +
        "dependency: use a machine with a global Playwright install (and NODE_PATH pointing at it).",
    );
  }
  const playwright = require(entry);
  let version = "unknown";
  try {
    version = JSON.parse(readFileSync(path.join(path.dirname(entry), "package.json"), "utf8")).version;
  } catch {
    // The version is informational only.
  }
  return { playwright, entry, version };
}

async function checkPrerequisites() {
  const { playwright, entry, version } = loadPlaywright();
  const chromiumPath = playwright.chromium.executablePath();
  const [ffmpeg, ffprobe] = await Promise.all([toolVersion("ffmpeg"), toolVersion("ffprobe")]);

  log(`node ${process.version}`);
  log(`playwright ${version} (${entry})`);
  log(`chromium ${chromiumPath} ${existsSync(chromiumPath) ? "(found)" : "(MISSING)"}`);
  log(`ffmpeg ${ffmpeg ?? "(MISSING)"}`);
  log(`ffprobe ${ffprobe ?? "(MISSING)"}`);

  const missing = [];
  if (!existsSync(chromiumPath)) {
    missing.push(`Playwright's Chromium (${chromiumPath}); this script never runs \`playwright install\``);
  }
  if (!ffmpeg) missing.push("ffmpeg on PATH");
  if (!ffprobe) missing.push("ffprobe on PATH");
  if (missing.length > 0) throw new SetupError(`missing prerequisite: ${missing.join("; ")}`);
  return { playwright };
}

// --- Child processes (build, server) -----------------------------------------------------------------------------

/** Process groups started by this script (detached children lead their own group). */
const liveGroups = new Set();

/**
 * Names whose values are blanked for the server and the build: the app's secrets (AI keys, GitHub token and App,
 * Upstash, Vercel, MCP token, demo signing secret) and anything else that looks like a credential.
 */
const SECRET_PREFIXES = /^(ANTHROPIC_|OPENAI_|GITHUB_|UPSTASH_|VERCEL_|AWS_)/;
const SECRET_NAMES = new Set(["MCP_AUTH_TOKEN", "DEMO_SIGNING_SECRET"]);
const SECRET_WORDS = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_KEY(_ID)?|PRIVATE_KEY|CREDENTIALS?|AUTH)(_|$)/i;
/** Every secret the app reads (`.env.example`), blanked even when unset so a local `.env` file cannot supply it. */
const APP_SECRETS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GITHUB_TOKEN",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "DEMO_SIGNING_SECRET",
  "MCP_AUTH_TOKEN",
  "VERCEL_TOKEN",
  "VERCEL_ORG_ID",
  "VERCEL_PROJECT_ID",
  "VERCEL_OIDC_TOKEN",
];
const LOCAL_ENV_FILES = [".env", ".env.local", ".env.production", ".env.production.local"];

function isSecretName(name) {
  return SECRET_PREFIXES.test(name) || SECRET_NAMES.has(name) || SECRET_WORDS.test(name);
}

function hasUrlCredentials(value) {
  try {
    const url = new URL(value);
    return url.username !== "" || url.password !== "";
  } catch {
    return false;
  }
}

/** Secret-looking names declared in local `.env` files, which Next.js would otherwise load for unset variables. */
function localEnvSecretNames() {
  const names = [];
  for (const file of LOCAL_ENV_FILES) {
    const full = path.join(ROOT, file);
    if (!existsSync(full)) continue;
    for (const line of readFileSync(full, "utf8").split("\n")) {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
      if (match && isSecretName(match[1])) names.push(match[1]);
    }
  }
  return names;
}

/**
 * The environment for `next build` and `next start`: `process.env` with every secret-bearing value blanked. Blank, not
 * deleted: Next.js only fills variables from `.env` files when they are undefined, and the app treats blank as unset.
 */
function serverEnv() {
  const env = { ...process.env };
  const blank = new Set([...APP_SECRETS, ...localEnvSecretNames()]);
  for (const [name, value] of Object.entries(env)) {
    if (isSecretName(name) || hasUrlCredentials(value ?? "")) blank.add(name);
  }
  for (const name of blank) env[name] = "";
  delete env.NODE_ENV; // next build / next start set it themselves.
  env.AI_PROVIDER = "mock";
  env.SANDBOX_PROVIDER = "off";
  env.NEXT_TELEMETRY_DISABLED = "1";
  return env;
}

/** Spawns `node <next> ...args` detached (its own process group), tracked for cleanup. */
function spawnNext(args, env, stdio) {
  const child = spawn(process.execPath, [NEXT_BIN, ...args], { cwd: ROOT, env, stdio, detached: true });
  if (child.pid !== undefined) liveGroups.add(child.pid);
  child.on("exit", () => {
    if (child.pid !== undefined && !groupAlive(child.pid)) liveGroups.delete(child.pid);
  });
  return child;
}

function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function signalGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
  } catch {
    // Already gone.
  }
}

async function waitGroupGone(pgid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (groupAlive(pgid)) {
    if (Date.now() > deadline) return false;
    await sleep(100);
  }
  return true;
}

/** SIGTERM to the whole process group, SIGKILL after the grace period; resolves once no member is left. */
async function stopGroup(pgid, label) {
  if (!groupAlive(pgid)) {
    liveGroups.delete(pgid);
    return;
  }
  signalGroup(pgid, "SIGTERM");
  if (!(await waitGroupGone(pgid, STOP_GRACE_MS))) {
    warn(`${label} (process group ${pgid}) ignored SIGTERM for ${STOP_GRACE_MS / 1000} s: sending SIGKILL`);
    signalGroup(pgid, "SIGKILL");
    await waitGroupGone(pgid, 5_000);
  }
  liveGroups.delete(pgid);
}

async function runBuild(env) {
  log("next build ...");
  const child = spawnNext(["build"], env, "inherit");
  const code = await new Promise((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("exit", (exitCode, signal) => resolve(signal ? -1 : exitCode));
  });
  if (child.pid !== undefined) await stopGroup(child.pid, "next build"); // stray build workers, if any
  if (code !== 0) throw new StepError(`next build failed (exit ${code})`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

/** Starts `next start` and waits for `GET /api/health` 200. Returns the server handle. */
async function startServer(port, env) {
  const child = spawnNext(["start", "-p", String(port), "-H", "127.0.0.1"], env, ["ignore", "pipe", "pipe"]);
  const output = [];
  const keep = (chunk) => {
    output.push(...String(chunk).split("\n").filter(Boolean));
    if (output.length > 40) output.splice(0, output.length - 40);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  let exited = null;
  child.on("exit", (code, signal) => {
    exited = signal ?? code;
  });
  const server = { pgid: child.pid, port, output };

  const base = `http://localhost:${port}`;
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  for (;;) {
    if (exited !== null) {
      throw new StepError(`next start exited early (${exited}):\n${output.slice(-15).join("\n")}`);
    }
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      throw new StepError(
        `GET /api/health did not answer 200 within ${HEALTH_TIMEOUT_MS / 1000} s:\n${output.slice(-15).join("\n")}`,
      );
    }
    await sleep(250);
  }
  log(`server ready on ${base} (process group ${server.pgid})`);
  return server;
}

async function stopServer(server) {
  if (!server || server.pgid === undefined || server.stopped) return;
  server.stopped = true;
  await stopGroup(server.pgid, "next start");
  const free = await isPortFree(server.port);
  if (groupAlive(server.pgid) || !free) {
    throw new StepError(`the server did not stop: process group ${server.pgid}, port ${server.port} free: ${free}`);
  }
  log(`server stopped (process group ${server.pgid} gone, port ${server.port} free)`);
}

// --- Browser helpers (run in the page) ---------------------------------------------------------------------------

/**
 * Init script: a small fixed caption on every page, re-added if a re-render removes it. Truthful in every frame:
 * the server runs with `AI_PROVIDER=mock` and no keys.
 */
function addCaption(text) {
  const id = "__demo-simulated-caption";
  const add = () => {
    if (!document.body || document.getElementById(id)) return;
    const caption = document.createElement("div");
    caption.id = id;
    caption.textContent = text;
    caption.setAttribute("aria-hidden", "true");
    Object.assign(caption.style, {
      position: "fixed",
      right: "16px",
      bottom: "16px",
      zIndex: "2147483647",
      pointerEvents: "none",
      padding: "7px 12px",
      borderRadius: "4px",
      // The app's own ink and paper, so it reads as a label of the footage and not as a warning.
      background: "var(--foreground)",
      color: "var(--background)",
      font: "600 15px/1.3 var(--font-spline-sans), ui-sans-serif, system-ui, sans-serif",
    });
    document.body.appendChild(caption);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", add, { once: true });
  else add();
  setInterval(add, 250);
}

/**
 * Installs `window.__demoCamera.glide(y, ms, selector)`: an eased frame-by-frame scroll of the window, or of the element
 * `selector` names (the sheet beside the source scrolls by itself). Starting one stops the other. Deterministic: no
 * smooth-scroll CSS, no timers.
 */
function installCamera() {
  let current = null;
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  window.__demoCamera = {
    glide(y, ms, selector) {
      const scroller = selector ? document.querySelector(selector) : document.scrollingElement;
      const to = Math.round(Math.min(scroller.scrollHeight - scroller.clientHeight, Math.max(0, y)));
      const from = scroller.scrollTop;
      const start = performance.now();
      const token = {};
      current = token;
      return new Promise((resolve) => {
        const tick = (now) => {
          if (current !== token) return resolve(false);
          const t = ms <= 0 ? 1 : Math.min(1, (now - start) / ms);
          scroller.scrollTop = Math.round(from + (to - from) * ease(t));
          if (t < 1) requestAnimationFrame(tick);
          else resolve(true);
        };
        requestAnimationFrame(tick);
      });
    },
  };
}

async function glide(page, y, ms, scroller = null) {
  await page.evaluate(([to, duration, selector]) => window.__demoCamera.glide(to, duration, selector), [y, ms, scroller]);
}

/** Top of an element in page coordinates. */
async function pageTop(locator) {
  return locator.evaluate((element) => element.getBoundingClientRect().top + window.scrollY);
}

// --- Clips -------------------------------------------------------------------------------------------------------

/** Loads a page, waits for its content, fonts and caption, and installs the camera (nothing is recorded yet). */
async function openPage(page, base, route, readySelector) {
  await page.goto(`${base}${route}`, { waitUntil: "load" });
  await page.locator(readySelector).first().waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.locator("#__demo-simulated-caption").waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
  await page.evaluate(installCamera);
}

/** What sticks at the top of the page and would cover the start of a section: the header. */
const HEADER_HEIGHT = 44;

/** The finished or running review on `/r/<id>`; the element carries its phase. */
const REVIEW = "[data-phase]";
/** The sheet on the left: it scrolls by itself, beside the source. */
const SHEET = 'aside[aria-label="Review summary"]';

/** A dispatched click: no mouse pointer, so no hover styles anywhere in the footage. */
const click = (locator) => locator.dispatchEvent("click");

const CLIPS = [
  {
    file: "01-home.webm",
    title: "home: the start page and its examples",
    footageOnly: true,
    async open(page, base) {
      await openPage(page, base, "/", '[data-file] [data-line]');
    },
    async play(page, mark) {
      const example = (name) => page.getByRole("list", { name: "Demo examples" }).getByRole("button", { name });
      await sleep(2_000);
      await click(example(/^Auto-refreshing ticket queue/));
      mark("another example selected");
      await sleep(2_000);
      await click(example(/^Product search endpoint/));
      mark("back to the product search example");
      await sleep(1_000);
      await click(page.getByRole("button", { name: "Reveal planted bugs" }));
      mark("planted bugs revealed");
      await sleep(2_000);
      // Down to the planted SQL injection, now bracketed in the diff.
      const planted = page.locator('[data-finding-start][data-line="54"]');
      await glide(page, (await pageTop(planted)) - 260, 1_500);
      mark("planted bug in the diff");
      await sleep(2_000);
    },
  },
  {
    file: "02-replay-multi-agent.webm",
    title: "replay: demo-ts-sql-injection (multi-agent)",
    footageOnly: false,
    async open(page, base) {
      // The page opens on the finished review; the replay starts on camera.
      await openPage(page, base, REPLAY_PATH, `${REVIEW}[data-phase="done"]`);
    },
    async play(page, mark) {
      const waitFor = (selector, name) =>
        page
          .locator(selector)
          .first()
          .waitFor({ state: "attached", timeout: STEP_TIMEOUT_MS })
          .then(() => mark(name));
      await click(page.getByRole("button", { name: "Replay", exact: true }));
      mark("replay restarted");
      await page.locator(`${REVIEW}[data-phase="running"]`).waitFor({ timeout: STEP_TIMEOUT_MS });

      const verdicts = Promise.all([
        waitFor('[data-verdict="merged"]', "first verdict (merge)"),
        waitFor('[data-verdict="verified"]', "first verifier verdict"),
      ]);
      const finished = waitFor(`${REVIEW}[data-phase="done"]`, "done");
      for (const pending of [verdicts, finished]) pending.catch(() => {}); // awaited below: no unhandled rejection

      // Four reviewers at work on the left; the first finding opens under its lines on the right.
      await waitFor("[data-reviewer]:nth-child(4)", "four specialists started");
      await waitFor(`${SHEET} li[data-finding-id]`, "first finding");
      await sleep(4_000);

      // What they are doing: their steps, tool calls and results.
      await page.keyboard.press("a");
      mark("activity in view");
      await sleep(1_200);
      await glide(page, 420, 3_500);
      await verdicts;
      await page.keyboard.press("a");
      mark("back to the changes");
      await finished;
      await sleep(2_500);

      // The result, one finding after the other: the list and the source move together.
      await page.keyboard.press("j");
      mark("second finding");
      await sleep(2_200);
      await page.keyboard.press("j");
      mark("third finding");
      await sleep(2_200);

      // The duplicates that were merged away, each with its reason.
      const leftOut = page.locator(`${SHEET} details`, { hasText: "Left out" });
      await leftOut.evaluate((element) => {
        element.open = true;
      });
      const top = await leftOut.evaluate((element) => element.offsetTop);
      await glide(page, top - 60, 900, SHEET);
      mark("left out open");
      await sleep(3_000);
    },
  },
  {
    file: "03-evals.webm",
    title: "evals: no results published yet, suite, methodology",
    footageOnly: true,
    async open(page, base) {
      await openPage(page, base, "/evals", '[data-testid="eval-no-results"]');
    },
    async play(page, mark) {
      mark("no results published yet");
      await sleep(2_000);
      await glide(page, (await pageTop(page.locator("#benchmark"))) - HEADER_HEIGHT, 1_500);
      mark("benchmark");
      await sleep(2_000);
      await glide(page, (await pageTop(page.locator("#methodology"))) - HEADER_HEIGHT, 1_500);
      mark("methodology");
      await sleep(1_800);
    },
  },
];

function contextOptions() {
  return {
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    colorScheme: "light",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  };
}

/** A context that only reaches the local server; any other request is aborted and reported. */
async function newContext(browser, base, blocked) {
  const context = await browser.newContext(contextOptions());
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url === base || url.startsWith(`${base}/`)) return route.continue();
    blocked.add(url);
    return route.abort();
  });
  await context.addInitScript(addCaption, CAPTION);
  return context;
}

async function probeDuration(file) {
  const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const value = Number.parseFloat(out.trim());
  if (!Number.isFinite(value)) throw new StepError(`ffprobe could not read the duration of ${file}`);
  return value;
}

async function recordClip(browser, base, clip, tmp, blocked) {
  const context = await newContext(browser, base, blocked);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const file = path.join(tmp, clip.file);
  try {
    await clip.open(page, base);
    await page.screencast.start({ path: file, size: VIEWPORT });
    const t0 = performance.now();
    const marks = [];
    await clip.play(page, (name) => marks.push({ name, at: (performance.now() - t0) / 1000 }));
    await page.screencast.stop();
    const duration = await probeDuration(file);
    if (pageErrors.length > 0) warn(`${clip.file}: page errors: ${pageErrors.join(" | ")}`);
    log(
      `clip ${clip.file} (${clip.title}): ${seconds(duration)}; marks: ` +
        marks.map((entry) => `${entry.name} @ ${seconds(entry.at)}`).join(", "),
    );
    return { ...clip, path: file, duration, marks };
  } finally {
    await context.close();
  }
}

/** `docs/screenshot.png`: the start page with an example and its diff (caption included). */
async function takeScreenshot(browser, base, tmp, blocked) {
  const context = await newContext(browser, base, blocked);
  try {
    const page = await context.newPage();
    await openPage(page, base, "/", "[data-file] [data-line]");
    await sleep(400);
    const file = path.join(tmp, "screenshot.png");
    await page.screenshot({ path: file });
    return file;
  } finally {
    await context.close();
  }
}

// --- Outputs -----------------------------------------------------------------------------------------------------

const partialFiles = new Set();

/** Copies into place through a temporary file in the destination directory and a rename (never a half-written file). */
async function publish(source, destination) {
  const target = path.join(ROOT, destination);
  await mkdir(path.dirname(target), { recursive: true });
  const partial = path.join(path.dirname(target), `.${path.basename(target)}.partial-${process.pid}`);
  partialFiles.add(partial);
  await copyFile(source, partial);
  await rename(partial, target);
  partialFiles.delete(partial);
  return (await stat(target)).size;
}

/**
 * GIF from the replay clip: lead-in trimmed, a fixed speed-up when longer than 25 s (to about 20 s), two-pass palette,
 * budget ladder.
 */
async function makeGif(replay, tmp) {
  const start = replay.marks.find((entry) => entry.name === "replay restarted")?.at ?? 0;
  const length = replay.duration - start;
  const speed = length <= GIF_MAX_SECONDS ? 1 : Math.ceil((length / GIF_TARGET_SECONDS) * 4) / 4;
  const gifSeconds = length / speed;
  if (gifSeconds < GIF_MIN_SECONDS) {
    throw new StepError(`the replay clip is too short for the GIF (${seconds(length)} after the lead-in)`);
  }
  for (const { width, fps } of GIF_LADDER) {
    const filters = `setpts=PTS/${speed},fps=${fps},scale=${width}:-1:flags=lanczos`;
    const palette = path.join(tmp, `palette-${width}-${fps}.png`);
    const gif = path.join(tmp, `demo-${width}-${fps}.gif`);
    const input = ["-v", "error", "-y", "-ss", start.toFixed(2), "-i", replay.path];
    await run("ffmpeg", [...input, "-vf", `${filters},palettegen=stats_mode=diff`, "-frames:v", "1", palette]);
    await run("ffmpeg", [
      ...input,
      "-i",
      palette,
      "-lavfi",
      `${filters}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
      "-loop",
      "0",
      gif,
    ]);
    const size = (await stat(gif)).size;
    if (size < GIF_BUDGET_BYTES) return { path: gif, width, fps, speed, start, size };
    log(`GIF at ${width}px / ${fps} fps is ${bytes(size)} (budget < ${bytes(GIF_BUDGET_BYTES)}): next rung`);
  }
  throw new StepError(`the GIF is over budget (< ${bytes(GIF_BUDGET_BYTES)}) even at 720px / 8 fps`);
}

async function probeGif(file) {
  const out = await run("ffprobe", [
    "-v",
    "error",
    "-count_frames",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=codec_name,width,height,nb_read_frames:format=duration",
    "-of",
    "json",
    file,
  ]);
  const info = JSON.parse(out);
  const stream = info.streams?.[0] ?? {};
  if (stream.codec_name !== "gif") throw new StepError(`ffprobe does not see a GIF in ${file}`);
  return {
    width: stream.width,
    height: stream.height,
    frames: Number(stream.nb_read_frames),
    duration: Number.parseFloat(info.format?.duration ?? "NaN"),
  };
}

// --- Main --------------------------------------------------------------------------------------------------------

const state = { browser: null, server: null, tmp: null };
let cleanupPromise = null;

/** Idempotent: closes the browser, stops the server's process group, removes temporary files. */
function cleanup() {
  cleanupPromise ??= (async () => {
    if (state.browser) {
      await Promise.race([state.browser.close().catch(() => {}), sleep(10_000)]);
      state.browser = null;
    }
    try {
      await stopServer(state.server);
    } catch (error) {
      console.error(`${LOG_PREFIX} ${error.message}`);
      process.exitCode = 1;
    }
    for (const pgid of [...liveGroups]) await stopGroup(pgid, "child process");
    for (const file of partialFiles) await rm(file, { force: true });
    if (state.tmp) await rm(state.tmp, { recursive: true, force: true });
  })();
  return cleanupPromise;
}

async function record(options, playwright) {
  if (options.skipBuild && !existsSync(BUILD_ID)) {
    throw new SetupError("--skip-build needs an existing build, but .next/BUILD_ID is missing (run without it)");
  }
  if (options.port !== null && !(await isPortFree(options.port))) {
    throw new StepError(`port ${options.port} is already in use`);
  }
  const env = serverEnv();
  if (options.skipBuild) log("--skip-build: reusing the existing .next build");
  else await runBuild(env);

  const port = options.port ?? (await getFreePort());
  state.tmp = await mkdtemp(path.join(os.tmpdir(), "codereview-demo-"));
  state.server = await startServer(port, env);
  const base = `http://localhost:${port}`;

  state.browser = await playwright.chromium.launch({
    channel: "chromium",
    headless: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  const blocked = new Set();
  const clips = [];
  for (const clip of CLIPS) {
    if (clip.footageOnly && !options.footage) continue;
    clips.push(await recordClip(state.browser, base, clip, state.tmp, blocked));
  }
  const screenshot = await takeScreenshot(state.browser, base, state.tmp, blocked);
  await state.browser.close();
  state.browser = null;
  await stopServer(state.server);
  if (blocked.size > 0) warn(`aborted ${blocked.size} request(s) to other hosts: ${[...blocked].join(", ")}`);

  const replay = clips.find((clip) => clip.file === "02-replay-multi-agent.webm");
  const expected = ["four specialists started", "first verdict (merge)", "done", "left out open"];
  const missing = expected.filter((name) => !replay.marks.some((entry) => entry.name === name));
  if (missing.length > 0) throw new StepError(`the replay clip is missing: ${missing.join(", ")}`);

  const gif = await makeGif(replay, state.tmp);
  const gifInfo = await probeGif(gif.path);
  const gifBytes = await publish(gif.path, OUT_GIF);
  log(
    `${OUT_GIF}: ${gifInfo.width}x${gifInfo.height}, ${gif.fps} fps, ${gifInfo.frames} frames, ` +
      `${seconds(gifInfo.duration)} (from ${seconds(gif.start)} of the replay clip at ${gif.speed}x), ${bytes(gifBytes)}`,
  );
  const screenshotBytes = await publish(screenshot, OUT_SCREENSHOT);
  log(`${OUT_SCREENSHOT}: ${VIEWPORT.width}x${VIEWPORT.height}, ${bytes(screenshotBytes)}`);

  if (options.footage) {
    let total = 0;
    for (const clip of clips) {
      const size = await publish(clip.path, `${OUT_VIDEO_DIR}/${clip.file}`);
      total += size;
      log(`${OUT_VIDEO_DIR}/${clip.file}: ${seconds(clip.duration)}, ${bytes(size)}`);
    }
    log(`footage total: ${bytes(total)} (commit budget <= ${bytes(FOOTAGE_BUDGET_BYTES)})`);
    if (total > FOOTAGE_BUDGET_BYTES) {
      warn(
        `the footage is over the commit budget: add /${OUT_VIDEO_DIR}/ to .gitignore and do not commit the clips ` +
          "(regenerate them with npm run demo:gif)",
      );
    }
  } else {
    log("--no-footage: docs/video/ left as it is");
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const { playwright } = await checkPrerequisites();
  if (options.check) {
    log("prerequisites ok");
    return 0;
  }
  await record(options, playwright);
  log("done");
  return 0;
}

let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    const code = signal === "SIGINT" ? 130 : 143;
    if (interrupted) process.exit(code);
    interrupted = true;
    console.error(`${LOG_PREFIX} ${signal}: stopping the browser and the server ...`);
    cleanup().finally(() => process.exit(code));
  });
}
// Last resort if the process exits without cleanup (e.g. an uncaught error): never leave a server running.
process.on("exit", () => {
  for (const pgid of liveGroups) signalGroup(pgid, "SIGKILL");
});

let exitCode = 0;
try {
  exitCode = await main();
} catch (error) {
  if (!interrupted) {
    exitCode = error instanceof SetupError ? 2 : 1;
    console.error(`${LOG_PREFIX} error: ${error instanceof Error ? error.message : String(error)}`);
    if (!(error instanceof SetupError || error instanceof StepError) && error instanceof Error && error.stack) {
      console.error(error.stack);
    }
  }
} finally {
  if (!interrupted) {
    await cleanup();
    process.exit(process.exitCode && exitCode === 0 ? process.exitCode : exitCode);
  }
}
