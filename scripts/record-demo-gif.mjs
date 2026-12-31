/**
 * Demo recorder (`npm run demo:gif`): turns the bundled recording `demo-ts-sql-injection` into `docs/demo.gif`, records
 * silent footage of the start page, the multi-agent replay and `/evals` into `docs/video/*.webm`, and takes
 * `docs/screenshot.png` and the two pictures of a signed-in person in `docs/images/`. No AI model is called for any of
 * it, and every frame carries an injected caption that says what it shows.
 *
 * Never part of the build, the gate, `npm test` or CI: it needs a browser and ffmpeg, which CI does not install.
 *
 * Steps:
 * 1. Prerequisites: Playwright from its preinstalled global install (never downloaded, not a project dependency), its
 *    Chromium, OpenSSL, and `ffmpeg` / `ffprobe` on PATH. `--check` stops here.
 * 2. The app, with the parts of the browser harness (`scripts/e2e/lib/`): a copy of the sources is built in `--work`
 *    (unless `--skip-build`), so `.next` of the repository stays as it is, and started on 127.0.0.1 with the Mock
 *    provider. Neither the server nor the browser can reach another machine, and nothing starts while the environment
 *    holds a credential of the app.
 * 3. One context per clip at 1280x800. Each clip is recorded with `page.screencast` once the page and its caption are
 *    on screen, so no frame is blank or unlabelled. Per clip the script logs its duration and the offsets of its marks
 *    (for the shot list).
 * 4. The same build again, now with sign-in against a fake GitHub and a fake store, for the pictures of
 *    `record-account-screens.mjs`.
 * 5. ffmpeg cuts the GIF from the replay clip (two-pass palette, budget < 8,000,000 bytes with a fixed fallback
 *    ladder). Every file is written to a temporary name and renamed, so a failed run never leaves a broken one.
 *
 * Exit codes: 0 ok; 1 a step failed (including a GIF over budget); 2 missing prerequisite or usage error.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { startFakeGitHub } from "./e2e/fake-github.mjs";
import { createSignIn } from "./e2e/fake-sign-in.mjs";
import { buildApp, killEverything, makeCertificate, ROOT, startApp, workspace } from "./e2e/lib/app.mjs";
import { launchBrowser, loadPlaywright } from "./e2e/lib/browser.mjs";
import { refuseRealCredentials, SetupError, StepError } from "./e2e/lib/env.mjs";
import {
  ACCOUNT_CAPTION,
  ACCOUNT_SCREENS,
  DEMO_REPOSITORIES,
  madeUpClient,
  startWithAccounts,
} from "./record-account-screens.mjs";

const VIEWPORT = { width: 1280, height: 800 };
const CAPTION = "Simulated: Mock provider, no AI model was called";
const REPLAY_PATH = "/r/demo-ts-sql-injection";
/** What `REPLAY_PATH` shows. `npm run record -- --live` replaces it with a run of a real model. */
const RECORDING = "demo/recordings/ts-sql-injection.json";

const OUT_GIF = "docs/demo.gif";
const OUT_SCREENSHOT = "docs/screenshot.png";
const OUT_VIDEO_DIR = "docs/video";
const OUT_IMAGES_DIR = "docs/images";

/** Decimal bytes (stricter than 8 MiB): one unambiguous number for this script and the docs guard test. */
const GIF_BUDGET_BYTES = 8_000_000;
/** Fixed fallback ladder: the first rung whose GIF fits the budget wins; none fits -> exit 1. */
const GIF_LADDER = [
  { width: 960, fps: 10 },
  { width: 800, fps: 10 },
  { width: 800, fps: 8 },
  { width: 720, fps: 8 },
];
/**
 * Only for the palette, never in the GIF: a box in the colour of warnings (`--warning-mark`), in every second frame so
 * that it counts as a change. The marks are too small to get one of the 256 colours, and would turn red.
 */
const PALETTE_SWATCH = "drawbox=w=24:h=24:color=0xb16d10:t=fill:enable='eq(mod(n,2),0)'";
const GIF_MIN_SECONDS = 12;
const GIF_MAX_SECONDS = 25;
/** A replay clip longer than GIF_MAX_SECONDS is sped up by a fixed factor (quarter steps) to about this length. */
const GIF_TARGET_SECONDS = 20;
/** The three clips are committed only when they total at most this many bytes; otherwise `/docs/video/` is ignored. */
const FOOTAGE_BUDGET_BYTES = 20_000_000;

const STEP_TIMEOUT_MS = 90_000;

const LOG_PREFIX = "[demo:gif]";

const USAGE = `Usage: npm run demo:gif -- [options]

Records docs/demo.gif (the multi-agent replay of the bundled recording demo-ts-sql-injection), silent footage in
docs/video/ (01-home.webm, 02-replay-multi-agent.webm, 03-evals.webm), docs/screenshot.png, and two pictures of a
signed-in person in docs/images/ (made-up account, repositories and reviews). No AI model is called, and every frame
has a caption that says what it shows.

Builds a copy of the app, starts it on this machine with the Mock provider and without any way to the network, records
with the preinstalled Playwright Chromium and converts with ffmpeg. Never run by CI, the gate or tests. Refuses to
start while the environment holds a credential of the app (GITHUB_TOKEN, ANTHROPIC_API_KEY, ...).

Options:
  --out <dir>      write below this directory instead of the repository (for a look before you replace anything)
  --work <dir>     where the copy of the app is built and kept (default: a directory in the system's temporary one)
  --skip-build     use the last build in the --work directory again
  --port <n>       port of the app (default: a free port)
  --no-footage     leave docs/video/ as it is
  --screens-only   only docs/screenshot.png and docs/images/
  --check          check the prerequisites (Playwright, its Chromium, OpenSSL, ffmpeg, ffprobe) and exit
  --help           print this help

Exit codes: 0 ok; 1 a step failed (including a GIF over budget); 2 missing prerequisite or usage error.`;

// --- Logging -----------------------------------------------------------------------------------------------------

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
  const options = { help: false, check: false, skipBuild: false, footage: true, screensOnly: false, port: null, out: ROOT, work: null };
  const flags = {
    "--help": () => (options.help = true),
    "-h": () => (options.help = true),
    "--check": () => (options.check = true),
    "--skip-build": () => (options.skipBuild = true),
    "--no-footage": () => (options.footage = false),
    "--screens-only": () => (options.screensOnly = true),
  };
  const values = {
    "--out": (value) => (options.out = path.resolve(value)),
    "--work": (value) => (options.work = path.resolve(value)),
    "--port": (value) => {
      const port = Number(value);
      if (!/^\d+$/.test(value) || port < 1 || port > 65_535) {
        throw new SetupError(`--port needs a port number between 1 and 65535 (got ${value})`);
      }
      options.port = port;
    },
  };
  for (let index = 0; index < argv.length; index += 1) {
    const [name, inline] = argv[index].split(/=(.*)/s);
    if (Object.hasOwn(flags, name) && inline === undefined) {
      flags[name]();
    } else if (Object.hasOwn(values, name)) {
      const value = inline ?? argv[(index += 1)];
      if (!value) throw new SetupError(`${name} needs a value`);
      values[name](value);
    } else {
      throw new SetupError(`unknown option ${argv[index]} (see --help)`);
    }
  }
  return options;
}

// --- Prerequisites -----------------------------------------------------------------------------------------------

/** Runs a command and resolves with its stdout; rejects with the stderr tail on failure. */
function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || error.message).trim().split("\n").slice(-15).join("\n");
        reject(new StepError(`${path.basename(command)} ${args.slice(0, 3).join(" ")}... failed:\n${detail}`));
      } else {
        resolve(String(stdout));
      }
    });
  });
}

async function checkPrerequisites() {
  const chromium = loadPlaywright();
  log(`node ${process.version}`);
  log(`chromium ${chromium.executablePath()}`);
  const missing = [];
  for (const [command, ...args] of [["ffmpeg", "-hide_banner", "-version"], ["ffprobe", "-hide_banner", "-version"], ["openssl", "version"]]) {
    const version = await run(command, args).then(
      (out) => out.split("\n")[0].trim(),
      () => null,
    );
    log(`${command} ${version ?? "(MISSING)"}`);
    if (version === null) missing.push(`${command} on PATH`);
  }
  if (missing.length > 0) throw new SetupError(`missing prerequisite: ${missing.join("; ")}`);
  return chromium;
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

/**
 * What the replay has to show, from the recording itself. Made by the Mock provider, it is simulated and always has
 * duplicates; made by a real model, it may have none, and the caption names that model.
 */
function readRecording() {
  const { simulated, model, events } = JSON.parse(readFileSync(path.join(ROOT, RECORDING), "utf8"));
  const verdicts = events.filter(({ type }) => type === "verdict");
  return {
    simulated,
    caption: simulated ? CAPTION : `Replay of a recorded run with ${model}`,
    found: events.some(({ type }) => type === "finding"),
    merged: verdicts.some(({ stage }) => stage === "merge"),
    verified: verdicts.some(({ stage }) => stage === "verify"),
    leftOut: verdicts.some(({ decision }) => decision === "dropped"),
    kept: verdicts.filter(({ decision }) => decision === "kept").length,
  };
}

// --- Browser helpers (run in the page) ---------------------------------------------------------------------------

/** Init script: a small fixed caption on every page, re-added if a re-render removes it. */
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

/** What stays at the top of it: the actions and the filters. */
const SHEET_BARS_HEIGHT = 84;

/** A dispatched click: no mouse pointer, so no hover styles anywhere in the footage. */
const click = (locator) => locator.dispatchEvent("click");

/** `caption` and `play` get what `readRecording` found out. */
const CLIPS = [
  {
    file: "01-home.webm",
    title: "home: the start page and its examples",
    footageOnly: true,
    caption: startPageCaption,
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
    caption: ({ caption }) => caption,
    async open(page, base) {
      // The page opens on the finished review; the replay starts on camera.
      await openPage(page, base, REPLAY_PATH, `${REVIEW}[data-phase="done"]`);
    },
    async play(page, mark, recording) {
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
        recording.merged && waitFor('[data-verdict="merged"]', "first verdict (merge)"),
        recording.verified && waitFor('[data-verdict]:not([data-verdict="merged"])', "first verifier verdict"),
      ]);
      const finished = waitFor(`${REVIEW}[data-phase="done"]`, "done");
      for (const pending of [verdicts, finished]) pending.catch(() => {}); // awaited below: no unhandled rejection

      // Four reviewers at work on the left; the first finding opens under its lines on the right.
      await waitFor("[data-reviewer]:nth-child(4)", "four specialists started");
      if (recording.found) await waitFor(`${SHEET} li[data-finding-id]`, "first finding");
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
      for (const name of ["second finding", "third finding"].slice(0, Math.max(0, recording.kept - 1))) {
        await page.keyboard.press("j");
        mark(name);
        await sleep(2_200);
      }

      // The duplicates that were merged away and the findings that were dropped, each with its reason.
      if (!recording.leftOut) return;
      const leftOut = page.locator(`${SHEET} details`, { hasText: "Left out" });
      await leftOut.evaluate((element) => {
        // The keys left a focus ring on the last row, which would scroll along.
        document.activeElement?.blur();
        element.open = true;
      });
      // Its heading comes to rest under the two bars that stay at the top of the sheet.
      const top = await leftOut.evaluate((element, bars) => {
        const sheet = element.closest("aside");
        return sheet.scrollTop + element.getBoundingClientRect().top - sheet.getBoundingClientRect().top - bars;
      }, SHEET_BARS_HEIGHT);
      await glide(page, top, 900, SHEET);
      mark("left out open");
      await sleep(3_000);
    },
  },
  {
    file: "03-evals.webm",
    // With published results this stops here: then the clip, its caption and the video script need another look.
    title: "evals: no results published yet, suite, methodology",
    footageOnly: true,
    caption: () => CAPTION,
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

/** The start page calls no model either way, but its examples say "Simulated" only as long as the recordings are. */
function startPageCaption({ simulated }) {
  return simulated ? CAPTION : "Demo pull requests with planted bugs";
}

/** A context that only reaches the local server; any other request is aborted and reported. */
async function newContext(browser, base, blocked, caption) {
  const context = await browser.newContext({
    baseURL: base,
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    colorScheme: "light",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url === base || url.startsWith(`${base}/`)) return route.continue();
    blocked.add(url);
    return route.abort();
  });
  await context.addInitScript(addCaption, caption);
  return context;
}

async function probeDuration(file) {
  const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const value = Number.parseFloat(out.trim());
  if (!Number.isFinite(value)) throw new StepError(`ffprobe could not read the duration of ${file}`);
  return value;
}

async function recordClip(browser, base, clip, recording, tmp, blocked) {
  const context = await newContext(browser, base, blocked, clip.caption(recording));
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const file = path.join(tmp, clip.file);
  try {
    await clip.open(page, base);
    await page.screencast.start({ path: file, size: VIEWPORT });
    const t0 = performance.now();
    const marks = [];
    await clip.play(page, (name) => marks.push({ name, at: (performance.now() - t0) / 1000 }), recording);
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

/** A picture of a page that `open` has brought into the right state. `before` prepares the context (signing in). */
async function takePicture(browser, base, { file, caption, open, before }, tmp, blocked) {
  const context = await newContext(browser, base, blocked, caption);
  try {
    await before?.(context);
    const page = await context.newPage();
    await open(page);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.locator("#__demo-simulated-caption").waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
    await sleep(400);
    const target = path.join(tmp, file);
    await page.screenshot({ path: target });
    return target;
  } finally {
    await context.close();
  }
}

// --- Outputs -----------------------------------------------------------------------------------------------------

const partialFiles = new Set();

/** Copies into place through a temporary file in the destination directory and a rename (never a half-written file). */
async function publish(source, out, destination) {
  const target = path.join(out, destination);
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
    await run("ffmpeg", [...input, "-vf", `${filters},${PALETTE_SWATCH},palettegen=stats_mode=diff`, "-frames:v", "1", palette]);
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

/** Undone in reverse order, however the run ends. */
const started = [];

async function cleanup() {
  for (const stop of started.splice(0).reverse()) {
    await stop().catch((error) => {
      warn(error.message);
      process.exitCode = 1;
    });
  }
  for (const file of partialFiles) await rm(file, { force: true });
}

async function stopNow(stop) {
  started.splice(started.indexOf(stop), 1);
  await stop();
}

async function record(options, chromium) {
  refuseRealCredentials();
  const recording = readRecording();
  if (!recording.simulated) log(`${RECORDING} is a real run: the text around the media in the docs has to say so, too`);

  const space = workspace(ROOT, options.work ?? path.join(os.tmpdir(), "codereview-ai-demo"));
  if (options.skipBuild) log(`--skip-build: using the last build in ${space.app}`);
  else {
    log(`next build in ${space.app} ...`);
    await buildApp(space);
  }
  const tmp = await mkdtemp(path.join(os.tmpdir(), "codereview-demo-"));
  started.push(() => rm(tmp, { recursive: true, force: true }));

  const client = madeUpClient();
  const tls = await makeCertificate(space);
  const fake = await startFakeGitHub({ tls, signIn: createSignIn(client), repositories: DEMO_REPOSITORIES });
  started.push(fake.close);
  const browser = await launchBrowser(chromium, fake);
  started.push(() => browser.close());
  const port = options.port ?? (await getFreePort());
  const blocked = new Set();

  // The app as it is for everybody, without sign-in.
  const app = await startApp(space, { port, fake, settings: {}, madeUp: [] });
  started.push(app.stop);
  log(`app ready on ${app.base}`);
  const clips = [];
  for (const clip of CLIPS) {
    if (options.screensOnly || (clip.footageOnly && !options.footage)) continue;
    clips.push(await recordClip(browser, app.base, clip, recording, tmp, blocked));
  }
  const pictures = [];
  const screenshot = {
    file: "screenshot.png",
    caption: startPageCaption(recording),
    open: (page) => openPage(page, app.base, "/", "[data-file] [data-line]"),
  };
  pictures.push({ to: OUT_SCREENSHOT, from: await takePicture(browser, app.base, screenshot, tmp, blocked) });
  await stopNow(app.stop);

  // The same build with sign-in, on the same port.
  const accounts = await startWithAccounts(space, { port, fake, client });
  started.push(accounts.stop);
  log(`app with sign-in ready on ${accounts.base}`);
  for (const { file, open } of ACCOUNT_SCREENS) {
    const picture = { file, caption: ACCOUNT_CAPTION, open: (page) => open(page, accounts), before: accounts.signIn };
    pictures.push({ to: `${OUT_IMAGES_DIR}/${file}`, from: await takePicture(browser, accounts.base, picture, tmp, blocked) });
  }
  await stopNow(accounts.stop);
  if (blocked.size > 0) warn(`aborted ${blocked.size} request(s) to other hosts: ${[...blocked].join(", ")}`);

  const { out } = options;
  if (!options.screensOnly) {
    const replay = clips.find((clip) => clip.file === "02-replay-multi-agent.webm");
    const gif = await makeGif(replay, tmp);
    const gifInfo = await probeGif(gif.path);
    const gifBytes = await publish(gif.path, out, OUT_GIF);
    log(
      `${OUT_GIF}: ${gifInfo.width}x${gifInfo.height}, ${gif.fps} fps, ${gifInfo.frames} frames, ` +
        `${seconds(gifInfo.duration)} (from ${seconds(gif.start)} of the replay clip at ${gif.speed}x), ${bytes(gifBytes)}`,
    );
  }
  for (const { from, to } of pictures) {
    log(`${to}: ${VIEWPORT.width}x${VIEWPORT.height}, ${bytes(await publish(from, out, to))}`);
  }
  if (options.screensOnly || !options.footage) {
    log(`${OUT_VIDEO_DIR}/ left as it is`);
    return;
  }
  let total = 0;
  for (const clip of clips) {
    const size = await publish(clip.path, out, `${OUT_VIDEO_DIR}/${clip.file}`);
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
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const chromium = await checkPrerequisites();
  if (options.check) {
    log("prerequisites ok");
    return;
  }
  await record(options, chromium);
  log("done");
}

// Last resort, also after an uncaught error: never leave a server running.
process.on("exit", killEverything);
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    const code = signal === "SIGINT" ? 130 : 143;
    if (interrupted) process.exit(code);
    interrupted = true;
    console.error(`${LOG_PREFIX} ${signal}: stopping the browser and the servers ...`);
    cleanup().finally(() => process.exit(code));
  });
}

try {
  await main();
} catch (error) {
  if (!interrupted) {
    process.exitCode = error instanceof SetupError ? 2 : 1;
    const known = error instanceof SetupError || error instanceof StepError;
    console.error(`${LOG_PREFIX} error:`, known ? error.message : error);
  }
} finally {
  if (!interrupted) await cleanup();
}
