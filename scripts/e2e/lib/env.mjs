/**
 * What the build and the server of the harness may know. Their environment is made from nothing: a short list of
 * harmless variables is copied, every credential the app reads is set to blank (so no `.env` file can supply it), and
 * the few secrets a scenario needs are made up at run time.
 */
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

/** A missing prerequisite, a usage error or an unsafe environment: exit code 2. */
export class SetupError extends Error {}
/** A step of the harness itself failed: exit code 1. */
export class StepError extends Error {}

/** Every credential that the app, or an SDK inside it, takes from the environment. */
export const APP_CREDENTIALS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY",
  "GITHUB_TOKEN",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "SESSION_SECRET",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "DEMO_SIGNING_SECRET",
  "MCP_AUTH_TOKEN",
  "VERCEL_TOKEN",
  "VERCEL_ORG_ID",
  "VERCEL_PROJECT_ID",
  "VERCEL_OIDC_TOKEN",
];

/** Addresses that would send an SDK somewhere else. */
const APP_ADDRESSES = ["ANTHROPIC_BASE_URL", "OPENAI_BASE_URL"];

/** Harmless, and needed to run Node at all. */
const COPIED = ["PATH", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "SystemRoot"];

/** The build downloads two fonts, so it may use the proxy of this machine. The server may not. */
const COPIED_FOR_BUILD = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

const isSet = (value) => typeof value === "string" && value.trim() !== "";

/**
 * Refuses to go on while the caller's environment holds a credential of the app. None of them would be passed on, but a
 * run of this harness must not even start next to a key that works. Names only: a value is never printed.
 */
export function refuseRealCredentials(env = process.env) {
  const found = APP_CREDENTIALS.filter((name) => isSet(env[name]));
  if (found.length === 0) return;
  throw new SetupError(
    `the environment holds ${found.join(", ")}. This harness only runs without real credentials. Put this in ` +
      `front of the command:\n  env ${found.map((name) => `-u ${name}`).join(" ")}`,
  );
}

/** A secret that never existed before this run. */
export const madeUpSecret = (bytes = 32) => randomBytes(bytes).toString("base64url");

function baseEnv(home) {
  const env = { HOME: home, NEXT_TELEMETRY_DISABLED: "1", AI_PROVIDER: "mock", SANDBOX_PROVIDER: "off" };
  for (const name of COPIED) if (process.env[name] !== undefined) env[name] = process.env[name];
  // Blank, not absent: Next.js fills absent variables from `.env` files, and the app reads blank as "not set".
  for (const name of [...APP_CREDENTIALS, ...APP_ADDRESSES]) env[name] = "";
  return env;
}

/** The environment of `next build`. `home` is an empty directory, so no tool finds a login in it. */
export function buildEnv({ home }) {
  const env = baseEnv(home);
  for (const name of COPIED_FOR_BUILD) if (process.env[name] !== undefined) env[name] = process.env[name];
  return env;
}

/**
 * The environment of `next start`. `settings` are the variables a scenario needs. A credential among them has to be
 * listed in `madeUp`, or this throws: that is the only way a value gets into one of those names.
 */
export function serverEnv({ home, preload, guardUrl, settings = {}, madeUp = [] }) {
  const env = { ...baseEnv(home), ...settings };
  const unexpected = APP_CREDENTIALS.filter((name) => isSet(env[name]) && !madeUp.includes(name));
  if (unexpected.length > 0) throw new SetupError(`${unexpected.join(", ")} must be made up by the harness`);
  env.NODE_OPTIONS = `--import ${pathToFileURL(preload).href}`;
  env.E2E_GUARD_URL = guardUrl;
  env.E2E_CREDENTIAL_NAMES = APP_CREDENTIALS.join(",");
  env.E2E_MADE_UP = madeUp.join(",");
  return env;
}
