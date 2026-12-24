/**
 * Demo credits: who pays for a live run on the server's AI key (ARCHITECTURE.md, "Demo credits").
 *
 * Three daily caps share one `KeyValueStore` (Upstash in production, memory as fallback): per visitor (an id in an
 * HMAC-signed cookie), per client IP (stored only as an HMAC hash, never raw) and a global cap across all visitors.
 * Counters live under `credits:{v|ip|g}:<YYYY-MM-DD UTC>:...` with a 2-day TTL, so each UTC day starts fresh.
 *
 * `consumeCredit` reads all three counters and denies without writing when any is already at its cap; otherwise it
 * increments all three (atomic `incr`) and denies if any new value passed its cap, so concurrent requests can never
 * be allowed past a cap. Credits are consumed at run start and never refunded. BYOK runs and replays never call it.
 *
 * Web APIs only (WebCrypto HMAC-SHA256, `crypto.getRandomValues`, `TextEncoder`): no Node-only modules, so
 * every surface and runtime can use it.
 */
import { base64UrlEncode } from "./base64url";
import type { CoreConfig } from "./config";
import type { KeyValueStore } from "./store/types";

/** Counters outlive their UTC day by a full day, so clock skew between instances never resets one early. */
export const CREDITS_TTL_SECONDS = 2 * 24 * 60 * 60;

/** Visitor ids: 16 random bytes, base64url without padding. */
export const VISITOR_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
/** HMAC-SHA256 output (32 bytes), base64url without padding: cookie MACs and IP hashes. */
const MAC_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Signed visitor cookie value: `<visitorId>.<mac>`. */
const SIGNED_VISITOR_PATTERN = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
const SIGNED_VISITOR_LENGTH = 22 + 1 + 43;

/** HMAC message prefixes (domain separation): a MAC made for one purpose never verifies for another. */
const VISITOR_MAC_CONTEXT = "credits:visitor:v1:";
const IP_HASH_CONTEXT = "credits:ip:v1:";

const VISITOR_ID_BYTES = 16;
const EPHEMERAL_SECRET_BYTES = 32;

export interface CreditLimits {
  /** Live runs per visitor (signed cookie) per UTC day. */
  perVisitor: number;
  /** Live runs per client IP per UTC day (a few visitors may share an IP). */
  perIp: number;
  /** Live runs across all visitors per UTC day. */
  globalDaily: number;
}

/** Which cap denied a run. */
export type CreditScope = "visitor" | "ip" | "global";

export interface CreditSubject {
  /** Verified visitor id (`verifyVisitorCookie` or `createVisitorId`). */
  visitorId: string;
  /** `hashClientIp(ip, secret)`. */
  ipHash: string;
  limits: CreditLimits;
  /** Current time; tests pass a fixed one. Defaults to now. */
  now?: Date;
}

export interface CreditStatus {
  /** Per-visitor daily limit. */
  limit: number;
  /** Runs left today for this visitor: the smaller of the visitor and IP headroom. */
  remaining: number;
  globalLimit: number;
  globalRemaining: number;
  /** Next UTC midnight (ISO 8601), when every counter starts again. */
  resetAt: string;
}

export type ConsumeCreditResult =
  | { allowed: true; remaining: number; resetAt: string }
  | { allowed: false; scope: CreditScope; resetAt: string };

export interface SigningSecret {
  secret: string;
  /** True when no `DEMO_SIGNING_SECRET` is configured and a random per-process secret is used instead. */
  ephemeral: boolean;
}

/** Credit caps from config: per visitor `RATE_LIMIT_PER_DAY`, per IP three times that, global `DEMO_DAILY_LIMIT`. */
export function creditLimitsFromConfig(config: Pick<CoreConfig, "rateLimitPerDay" | "demo">): CreditLimits {
  return {
    perVisitor: config.rateLimitPerDay,
    perIp: 3 * config.rateLimitPerDay,
    globalDaily: config.demo.dailyLimit,
  };
}

/**
 * Kept on `globalThis` (like the store singleton) so every Next.js module graph in a process (route handlers,
 * server-rendered pages) signs and verifies with the same ephemeral secret.
 */
const EPHEMERAL_SECRET_KEY = Symbol.for("codereview-ai.core.credits.ephemeralSecret");

type GlobalWithSecret = typeof globalThis & { [EPHEMERAL_SECRET_KEY]?: string };

/**
 * HMAC key for visitor cookies and IP hashes: the configured `DEMO_SIGNING_SECRET`, else one random 32-byte secret
 * per process (memoised). With an ephemeral secret, cookies stop verifying after a restart or on another instance,
 * so visitors get a new id; the IP and global caps still hold.
 */
export function resolveSigningSecret(config: Pick<CoreConfig, "demo">): SigningSecret {
  if (config.demo.signingSecret) {
    return { secret: config.demo.signingSecret, ephemeral: false };
  }
  const holder = globalThis as GlobalWithSecret;
  holder[EPHEMERAL_SECRET_KEY] ??= base64UrlEncode(randomBytes(EPHEMERAL_SECRET_BYTES));
  return { secret: holder[EPHEMERAL_SECRET_KEY], ephemeral: true };
}

/** A new random visitor id (16 bytes, base64url, 22 characters). */
export function createVisitorId(): string {
  return base64UrlEncode(randomBytes(VISITOR_ID_BYTES));
}

/** Cookie value for `id`: `<id>.<base64url HMAC-SHA256>`. */
export async function signVisitorId(id: string, secret: string): Promise<string> {
  if (!VISITOR_ID_PATTERN.test(id)) {
    throw new TypeError("Visitor ids must be 22 base64url characters.");
  }
  return `${id}.${await hmacBase64Url(secret, VISITOR_MAC_CONTEXT + id)}`;
}

/**
 * The visitor id in a signed cookie value, or `null` when the value is missing, malformed or its MAC does not match
 * `secret`. Shape and length are checked before any crypto; the MAC comparison is constant-time.
 */
export async function verifyVisitorCookie(value: string | null | undefined, secret: string): Promise<string | null> {
  if (typeof value !== "string" || value.length !== SIGNED_VISITOR_LENGTH || !SIGNED_VISITOR_PATTERN.test(value)) {
    return null;
  }
  const id = value.slice(0, 22);
  const mac = value.slice(23);
  const expected = await hmacBase64Url(secret, VISITOR_MAC_CONTEXT + id);
  return constantTimeEqual(mac, expected) ? id : null;
}

/** Keyed hash of a client IP (base64url HMAC-SHA256), so raw IPs are never stored. Deterministic per secret. */
export async function hashClientIp(ip: string, secret: string): Promise<string> {
  return hmacBase64Url(secret, IP_HASH_CONTEXT + ip);
}

/** `YYYY-MM-DD` of `now` in UTC. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Next UTC midnight after `now` (ISO 8601). */
export function nextUtcMidnight(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

/** Store keys of the three counters for `subject` on the UTC day of `now`. */
export function creditKeys(
  { visitorId, ipHash }: Pick<CreditSubject, "visitorId" | "ipHash">,
  now: Date = new Date(),
): { visitor: string; ip: string; global: string } {
  // Both parts are always generated server-side; checking them keeps untrusted text out of store keys.
  if (!VISITOR_ID_PATTERN.test(visitorId)) {
    throw new TypeError("Visitor ids must be 22 base64url characters.");
  }
  if (!MAC_PATTERN.test(ipHash)) {
    throw new TypeError("IP hashes must come from hashClientIp.");
  }
  const day = utcDay(now);
  return {
    visitor: `credits:v:${day}:${visitorId}`,
    ip: `credits:ip:${day}:${ipHash}`,
    global: `credits:g:${day}`,
  };
}

/** Today's credit status for a visitor. Reads only; never consumes. */
export async function getCreditStatus(store: KeyValueStore, subject: CreditSubject): Promise<CreditStatus> {
  const now = subject.now ?? new Date();
  const { limits } = subject;
  const counts = await readCounts(store, creditKeys(subject, now));
  return {
    limit: limits.perVisitor,
    remaining: headroom(limits, counts),
    globalLimit: limits.globalDaily,
    globalRemaining: Math.max(0, limits.globalDaily - counts.global),
    resetAt: nextUtcMidnight(now),
  };
}

/**
 * Consumes one credit for a live run. Denies without writing when any counter is already at its cap; otherwise
 * increments all three and denies (first exceeded scope: visitor, ip, global) if any new value passed its cap.
 * No refunds: a denied increment still counts.
 */
export async function consumeCredit(store: KeyValueStore, subject: CreditSubject): Promise<ConsumeCreditResult> {
  const now = subject.now ?? new Date();
  const { limits } = subject;
  const keys = creditKeys(subject, now);
  const resetAt = nextUtcMidnight(now);

  const before = await readCounts(store, keys);
  const blocked = exceededScope(limits, before, (count, cap) => count >= cap);
  if (blocked) {
    return { allowed: false, scope: blocked, resetAt };
  }

  const ttl = { ttlSeconds: CREDITS_TTL_SECONDS };
  const [visitor, ip, global] = await Promise.all([
    store.incr(keys.visitor, ttl),
    store.incr(keys.ip, ttl),
    store.incr(keys.global, ttl),
  ]);
  const after = { visitor, ip, global };
  const exceeded = exceededScope(limits, after, (count, cap) => count > cap);
  if (exceeded) {
    return { allowed: false, scope: exceeded, resetAt };
  }
  return { allowed: true, remaining: headroom(limits, after), resetAt };
}

interface Counts {
  visitor: number;
  ip: number;
  global: number;
}

async function readCounts(store: KeyValueStore, keys: { visitor: string; ip: string; global: string }): Promise<Counts> {
  const [visitor, ip, global] = await Promise.all([
    store.get<unknown>(keys.visitor),
    store.get<unknown>(keys.ip),
    store.get<unknown>(keys.global),
  ]);
  return { visitor: toCount(visitor), ip: toCount(ip), global: toCount(global) };
}

function exceededScope(
  limits: CreditLimits,
  counts: Counts,
  over: (count: number, cap: number) => boolean,
): CreditScope | null {
  if (over(counts.visitor, limits.perVisitor)) return "visitor";
  if (over(counts.ip, limits.perIp)) return "ip";
  if (over(counts.global, limits.globalDaily)) return "global";
  return null;
}

function headroom(limits: CreditLimits, counts: Counts): number {
  return Math.max(0, Math.min(limits.perVisitor - counts.visitor, limits.perIp - counts.ip));
}

/** Counter value from the store (`null` when missing; Upstash may hand back numeric strings). */
function toCount(value: unknown): number {
  const count = typeof value === "string" ? Number(value) : value;
  return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

async function hmacBase64Url(secret: string, message: string): Promise<string> {
  if (secret.length === 0) {
    throw new TypeError("The signing secret must not be empty.");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return base64UrlEncode(new Uint8Array(mac));
}

/** Compares two strings in time that depends only on their length (callers pass equal-length MACs). */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
