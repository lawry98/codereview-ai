/**
 * Unpadded base64url (RFC 4648 section 5) for random ids and MACs (share ids, visitor ids, credit HMACs).
 *
 * Written without `Buffer` or `btoa`, so it runs in every runtime and surface (SDK-free, client-safe).
 */

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Encodes `bytes` as unpadded base64url: `ceil(8n / 6)` characters from `[A-Za-z0-9_-]`. */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const chunk = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((bytes.length - i) * 8) / 6));
    for (let j = 0; j < chars; j += 1) out += BASE64URL_ALPHABET[(chunk >> (18 - 6 * j)) & 63];
  }
  return out;
}
