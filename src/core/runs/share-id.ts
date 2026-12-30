/**
 * What an id of a run says about it. No imports, so browser code may use this module directly (`@/core/runs/share-id`);
 * the rest of the share links is in `share.ts`.
 */

/** Share ids: 16 random bytes as unpadded base64url (128 bits, 22 characters). */
export const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** Ids starting with this name a bundled demo recording (`demo-<slug>`), never a stored run. */
export const BUNDLED_RECORDING_PREFIX = "demo-";

/**
 * True when `value` is a share id: `SHARE_ID_PATTERN` and not starting with `BUNDLED_RECORDING_PREFIX`, so the two
 * id spaces never overlap (a 22-character `demo-...` id always means a bundled recording).
 */
export function isShareId(value: unknown): value is string {
  return typeof value === "string" && SHARE_ID_PATTERN.test(value) && !value.startsWith(BUNDLED_RECORDING_PREFIX);
}
