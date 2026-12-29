/**
 * The cryptography of accounts: keys derived from `SESSION_SECRET`, sealing with AES-256-GCM, and random ids.
 *
 * Node only. Nothing here logs, and nothing throws with a value in its text.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createSecretKey,
  hkdfSync,
  type KeyObject,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/**
 * One key per purpose, so that text made for one is worthless for another. `KeyObject`s, because they show nothing of the
 * key when somebody prints or serialises them.
 */
export interface AccountKeys {
  /** Signs the session id in the cookie. */
  cookieMac: KeyObject;
  /** Seals the cookie of a sign-in that is under way. */
  flowSeal: KeyObject;
  /** Seals the GitHub tokens in the store. */
  tokenSeal: KeyObject;
  /** Hashes addresses for counters. */
  ipHash: KeyObject;
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** `v1.<iv>.<tag>.<data>`, each base64url without padding. */
const SEALED_PATTERN = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]+)$/;

/** HKDF-SHA256. The same secret gives the same keys on every server instance. */
export function deriveAccountKeys(sessionSecret: string): AccountKeys {
  const derive = (name: string): KeyObject =>
    createSecretKey(Buffer.from(hkdfSync("sha256", sessionSecret, "", `codereview-ai/${name}/v1`, KEY_BYTES)));
  return {
    cookieMac: derive("cookie-mac"),
    flowSeal: derive("flow-seal"),
    tokenSeal: derive("token-seal"),
    ipHash: derive("ip-hash"),
  };
}

/**
 * Encrypts `text`. `context` is not secret and not stored: `openSealed` needs the same one, so a sealed text that was
 * copied to another place does not open there.
 */
export function seal(key: KeyObject, text: string, context: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return ["v1", ...[iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url"))].join(".");
}

/** The text, or null for anything that `seal` did not make with this key and context. */
export function openSealed(key: KeyObject, sealed: unknown, context: string): string | null {
  const parts = typeof sealed === "string" ? SEALED_PATTERN.exec(sealed) : null;
  if (parts === null) return null;
  const [iv, tag, data] = parts.slice(1).map((part) => Buffer.from(part, "base64url"));
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES })
      .setAAD(Buffer.from(context))
      .setAuthTag(tag);
    return decipher.update(data, undefined, "utf8") + decipher.final("utf8");
  } catch {
    return null;
  }
}

/** HMAC-SHA256 of `text`: 43 base64url characters. */
export function keyedHash(key: KeyObject, text: string): string {
  return createHmac("sha256", key).update(text).digest("base64url");
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Random bytes as base64url: 16 make the 22 characters of a comment, post or preview id. */
export function randomId(bytes = 16): string {
  return randomBytes(bytes).toString("base64url");
}

/** Compares in the same time wherever the two differ, so nobody can find the right value step by step. */
export function sameText(a: string, b: string): boolean {
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}
