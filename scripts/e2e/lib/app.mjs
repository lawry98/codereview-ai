/**
 * The app under test, in a directory of its own: a copy of the sources without tests, `.env` files or an old build, with
 * hard links to `node_modules`. A build in it touches nothing in the repository, where other people may be at work.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, cp, link, mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { buildEnv, serverEnv, SetupError, StepError } from "./env.mjs";

export const ROOT = fileURLToPath(new URL("../../..", import.meta.url)).replace(/\/$/, "");
const PRELOAD = fileURLToPath(new URL("../preload.mjs", import.meta.url));

const BUILD_TIMEOUT_MS = 10 * 60_000;
const START_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 10_000;

/** Top-level entries of the repository that the app does not need, or must not get. */
const NOT_COPIED = new Set([".git", ".next", "node_modules", "dist", "coverage", "out", "build", "scripts", "docs"]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Paths of one run. `work` stays between runs, so `--skip-build` finds the last build. */
export function workspace(source, work) {
  const id = createHash("sha256").update(source).digest("hex").slice(0, 8);
  const dir = work ?? path.join(os.tmpdir(), `codereview-ai-e2e-${id}`);
  return { source, dir, app: path.join(dir, "app"), home: path.join(dir, "home"), log: (name) => path.join(dir, `${name}.log`) };
}

/** Copies the sources, links the packages and runs `next build`. */
export async function buildApp(space) {
  if (!existsSync(path.join(space.source, "node_modules", "next"))) {
    throw new SetupError(`${space.source} has no node_modules: run npm ci there first`);
  }
  await mkdir(space.app, { recursive: true });
  await mkdir(space.home, { recursive: true });
  for (const name of await readdir(space.app)) {
    if (name !== "node_modules") await rm(path.join(space.app, name), { recursive: true, force: true });
  }
  await cp(space.source, space.app, {
    recursive: true,
    filter: (from) => {
      const relative = path.relative(space.source, from);
      const name = path.basename(from);
      if (NOT_COPIED.has(relative)) return false;
      if (name.startsWith(".env") || name.endsWith(".pem")) return false;
      return !/\.test\.tsx?$/.test(name) && !name.endsWith(".tsbuildinfo");
    },
  });
  await linkPackages(space);

  const { code, output } = await runNext(space, ["build"], buildEnv(space), BUILD_TIMEOUT_MS);
  await writeFile(space.log("build"), output);
  if (code !== 0) {
    throw new StepError(`next build failed (${code}), see ${space.log("build")}:\n${output.trim().split("\n").slice(-20).join("\n")}`);
  }
}

/** Hard links are as good as a copy for the bundler, which refuses packages behind a link that leaves the project. */
async function linkPackages({ source, app }) {
  const lock = createHash("sha256").update(await readFile(path.join(source, "package-lock.json"))).digest("hex");
  const target = path.join(app, "node_modules");
  const stamp = path.join(target, ".e2e-lock");
  if (existsSync(stamp) && (await readFile(stamp, "utf8")) === lock) return;
  await rm(target, { recursive: true, force: true });
  await linkTree(path.join(source, "node_modules"), target);
  await writeFile(stamp, lock);
}

async function linkTree(from, to) {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) await linkTree(source, target);
    else if (entry.isSymbolicLink()) await symlink(await readlink(source), target);
    else await link(source, target).catch(() => copyFile(source, target)); // another file system has no hard links
  }
}

// --- Processes ---------------------------------------------------------------------------------------------------

/** Process groups of this run. `next` starts children of its own, so a group is stopped as a whole. */
const groups = new Set();

function spawnNext({ app }, args, env) {
  const bin = path.join(app, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [bin, ...args], { cwd: app, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  if (child.pid !== undefined) groups.add(child.pid);
  return child;
}

async function runNext(space, args, env, timeoutMs) {
  const child = spawnNext(space, args, env);
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
  const timer = setTimeout(() => signalGroup(child.pid, "SIGKILL"), timeoutMs);
  const code = await new Promise((resolve) => {
    child.on("error", (error) => resolve(error.message));
    child.on("close", (exitCode, signal) => resolve(signal ?? exitCode));
  });
  clearTimeout(timer);
  await stopGroup(child.pid);
  return { code, output };
}

function signalGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

async function stopGroup(pgid) {
  if (pgid === undefined || !groups.has(pgid)) return;
  signalGroup(pgid, "SIGTERM");
  const deadline = Date.now() + STOP_GRACE_MS;
  while (signalGroup(pgid, 0)) {
    if (Date.now() > deadline) {
      signalGroup(pgid, "SIGKILL");
      break;
    }
    await sleep(50);
  }
  groups.delete(pgid);
}

/** For the exit handlers: nothing may stay behind, however the run ends. */
export function killEverything() {
  for (const pgid of groups) signalGroup(pgid, "SIGKILL");
}

// --- Server ------------------------------------------------------------------------------------------------------

async function assertPortIsFree(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", () => reject(new SetupError(`port ${port} is in use: choose another one with --port`)));
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });
}

/**
 * Starts the built app on `port` against `fake`. It returns only after the process that listens there has reported that
 * its guard is in place and that it sees no credential, and after the app itself says that it runs on the Mock provider.
 */
export async function startApp(space, { port, fake, settings, madeUp }) {
  if (!existsSync(path.join(space.app, ".next", "BUILD_ID"))) {
    throw new SetupError(`there is no build in ${space.app}: run once without --skip-build`);
  }
  await mkdir(space.home, { recursive: true });
  await assertPortIsFree(port);
  const env = serverEnv({ home: space.home, preload: PRELOAD, guardUrl: fake.apiUrl, settings, madeUp });
  const child = spawnNext(space, ["start", "-p", String(port), "-H", "127.0.0.1"], env);
  const output = [];
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => output.push(String(chunk)));
  let exit = null;
  child.on("close", (code, signal) => (exit = signal ?? code));

  const base = `http://127.0.0.1:${port}`;
  const app = { base, output, stop: () => stopGroup(child.pid) };
  const fail = async (message) => {
    await app.stop();
    throw new StepError(`${message}\n${output.join("").trim().split("\n").slice(-15).join("\n")}`);
  };

  const deadline = Date.now() + START_TIMEOUT_MS;
  let health = null;
  while (health === null) {
    if (exit !== null) await fail(`next start ended early (${exit}):`);
    if (Date.now() > deadline) await fail("GET /api/health gave no answer in time:");
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5_000) });
      health = await response.json();
    } catch {
      await sleep(200);
    }
  }

  const findReport = () => fake.state.guard.listening.find((entry) => entry.port === port);
  for (let tries = 0; tries < 20 && findReport() === undefined; tries += 1) await sleep(100);
  const report = findReport();
  if (report === undefined) await fail("The server did not report its guard, so it could reach the network:");
  if (!report.guarded) await fail("The guard does not stop connections to other machines:");
  if (report.credentials.length > 0) await fail(`The server can see ${report.credentials.join(", ")}:`);
  if (health.provider !== "mock" || health.simulated !== true) await fail("The server does not run on the Mock provider:");
  return app;
}

/** A key and a certificate for github.com on this machine. Node.js cannot make a certificate, so this needs OpenSSL. */
export async function makeCertificate({ dir }) {
  const [key, cert] = [path.join(dir, "tls-key.pem"), path.join(dir, "tls-cert.pem")];
  await mkdir(dir, { recursive: true });
  try {
    await promisify(execFile)("openssl", [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
      ...["-subj", "/CN=github.com", "-addext", "subjectAltName=DNS:github.com"],
      ...["-keyout", key, "-out", cert],
    ]);
  } catch (error) {
    throw new SetupError(`openssl could not make a certificate (is it installed?): ${String(error.stderr ?? error.message).trim()}`);
  }
  return { key: await readFile(key), cert: await readFile(cert) };
}
