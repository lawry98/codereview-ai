/**
 * Loaded into every Node process of the server under test (`NODE_OPTIONS=--import`), before Next.js.
 *
 * - `fetch` to api.github.com and github.com goes to the fake GitHub on this machine.
 * - Any other connection that would leave this machine fails, whatever library opens it: the check sits in the socket
 *   itself, below `fetch`, `http`, `https` and every SDK.
 * - It tells the harness that it is in place, on which port its process listens, which credentials it can see, and
 *   every host it had to refuse. The harness does not start without that report.
 */
import http from "node:http";
import net from "node:net";

const guardUrl = process.env.E2E_GUARD_URL;
if (!guardUrl) throw new Error("e2e: E2E_GUARD_URL is missing");

const GITHUB_HOSTS = new Set(["api.github.com", "github.com"]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]", ""]);
/** Reserved for documentation: no machine has it. */
const PROBE_HOST = "192.0.2.1";

const realFetch = globalThis.fetch;

function report(entry) {
  realFetch(`${guardUrl}/__guard`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pid: process.pid, ...entry }),
  }).catch(() => {
    // The harness is gone, and with it everybody who could read this.
  });
}

function refuse(host) {
  if (host !== PROBE_HOST) report({ kind: "refused", host });
  return new TypeError(`e2e: a connection to ${host} was refused`);
}

/** The host a socket is about to connect to; null for a socket file on this machine. */
function hostOf(args) {
  // `net.connect` passes its arguments on as one array.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (first !== null && typeof first === "object") {
    if (typeof first.path === "string" && first.host == null && first.port == null) return null;
    return String(first.host ?? "");
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return null;
  return typeof second === "string" ? second : "";
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const host = hostOf(args);
  if (host !== null && !LOOPBACK.has(host)) throw refuse(host);
  return connect.apply(this, args);
};

globalThis.fetch = async function guardedFetch(input, init) {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (GITHUB_HOSTS.has(url.hostname)) {
    const to = `${guardUrl}/${url.hostname}${url.pathname}${url.search}`;
    return realFetch(input instanceof Request ? new Request(to, input) : to, init);
  }
  if (!LOOPBACK.has(url.hostname)) throw refuse(url.hostname);
  return realFetch(input, init);
};

const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function reportingListen(...args) {
  this.once("listening", () => {
    const address = this.address();
    if (address === null || typeof address === "string") return;
    const madeUp = new Set((process.env.E2E_MADE_UP ?? "").split(","));
    const credentials = (process.env.E2E_CREDENTIAL_NAMES ?? "")
      .split(",")
      .filter((name) => (process.env[name] ?? "").trim() !== "" && !madeUp.has(name));
    report({ kind: "listening", port: address.port, credentials, guarded: isGuarded() });
  });
  return listen.apply(this, args);
};

/** Tries to leave this machine and expects to fail. */
function isGuarded() {
  try {
    net.connect({ host: PROBE_HOST, port: 443 }).destroy();
    return false;
  } catch {
    return true;
  }
}
