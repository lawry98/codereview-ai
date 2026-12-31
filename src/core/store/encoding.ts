/** What both adapters accept as a value and as a lifetime, so code that works with one works with the other. */

/** JSON text of `value`; a `TypeError` for what has none (`undefined`, a function). */
export function toJson(value: unknown): string {
  const json = JSON.stringify(value) as string | undefined;
  if (json === undefined) {
    throw new TypeError("KeyValueStore values must be JSON-serialisable.");
  }
  return json;
}

/** Redis `EX` needs a positive whole number of seconds. */
export function assertValidTtl(ttlSeconds: number | undefined): void {
  if (ttlSeconds !== undefined && !(Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0)) {
    throw new RangeError("ttlSeconds must be a positive integer.");
  }
}
