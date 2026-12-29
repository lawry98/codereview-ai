import {
  type CoreConfig,
  getClientIdentifier,
  hashClientIp,
  type KeyValueStore,
  resolveSigningSecret,
  utcDay,
} from '@/core';

/**
 * Runs with a visitor's own key that are saved per network and UTC day. They cost no demo credit, so without this limit
 * one address could fill the store.
 */
export const MAX_OWN_KEY_SAVES_PER_DAY = 20;

/** Two days, like the demo credits: longer than the day a counter is for. */
const COUNTER_TTL_SECONDS = 2 * 24 * 60 * 60;

/**
 * Counts one more save of a run with the visitor's own key; false when today's are used up. Call it right before saving.
 * The address is only stored as a keyed hash. Store failures propagate.
 */
export async function countOwnKeySave(
  request: Request,
  config: Pick<CoreConfig, 'demo'>,
  store: KeyValueStore,
  now: Date = new Date()
): Promise<boolean> {
  const { secret } = resolveSigningSecret(config);
  const ipHash = await hashClientIp(getClientIdentifier(request.headers), secret);
  const count = await store.incr(`rl:byok-save:${ipHash}:${utcDay(now)}`, { ttlSeconds: COUNTER_TTL_SECONDS });
  return count <= MAX_OWN_KEY_SAVES_PER_DAY;
}
