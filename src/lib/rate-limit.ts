/**
 * Simple in-memory, per-IP daily rate limiter.
 *
 * State lives in the server process, so on serverless platforms (e.g. Vercel)
 * each warm instance keeps its own counters and they reset on cold starts.
 * That is good enough to deter casual abuse; for a hard guarantee, swap the
 * Map for a shared store such as Upstash Redis (available in the Vercel Marketplace).
 */

interface RateLimitEntry {
  count: number;
  date: string; // Date string for daily reset (YYYY-MM-DD)
}

const rateLimitStore = new Map<string, RateLimitEntry>();
let lastPrunedDate = '';

const DEFAULT_DAILY_LIMIT = 3;
const DAILY_LIMIT = Number(process.env.RATE_LIMIT_PER_DAY) || DEFAULT_DAILY_LIMIT;

/**
 * Get today's date string (YYYY-MM-DD)
 */
function getTodayString(): string {
  return new Date().toISOString().split('T')[0];
}

/**
 * Check whether a client may make another request today.
 * @param identifier - Client identifier (usually the IP address)
 */
export function checkRateLimit(identifier: string): {
  allowed: boolean;
  remaining: number;
  limit: number;
} {
  const limit = DAILY_LIMIT;
  const today = getTodayString();

  // Get or initialize entry
  const entry = rateLimitStore.get(identifier);

  // Reset if it's a new day
  if (!entry || entry.date !== today) {
    pruneStaleEntries(today);
    rateLimitStore.set(identifier, { count: 0, date: today });
    return { allowed: true, remaining: limit - 1, limit };
  }

  // Check if limit exceeded
  if (entry.count >= limit) {
    return { allowed: false, remaining: 0, limit };
  }

  return { allowed: true, remaining: limit - entry.count - 1, limit };
}

/**
 * Increment the rate limit counter
 * @param identifier - Client identifier (usually the IP address)
 */
export function incrementRateLimit(identifier: string): void {
  const today = getTodayString();
  const entry = rateLimitStore.get(identifier);

  if (!entry || entry.date !== today) {
    rateLimitStore.set(identifier, { count: 1, date: today });
  } else {
    entry.count += 1;
  }
}

/**
 * Get IP address from request headers
 * @param headers - Request headers
 */
export function getClientIdentifier(headers: Headers): string {
  // Try to get real IP from various headers (for deployments behind proxies)
  const forwardedFor = headers.get('x-forwarded-for');
  const realIp = headers.get('x-real-ip');
  const cfConnectingIp = headers.get('cf-connecting-ip'); // Cloudflare

  if (forwardedFor) {
    // x-forwarded-for can be a comma-separated list, take the first one
    return forwardedFor.split(',')[0].trim();
  }

  if (realIp) {
    return realIp;
  }

  if (cfConnectingIp) {
    return cfConnectingIp;
  }

  // Fallback to a default if we can't determine IP
  return 'unknown-ip';
}

/**
 * Drop entries from previous days so the store doesn't grow without bound.
 */
function pruneStaleEntries(today: string): void {
  if (lastPrunedDate === today) return;
  lastPrunedDate = today;
  for (const [key, entry] of rateLimitStore.entries()) {
    if (entry.date !== today) {
      rateLimitStore.delete(key);
    }
  }
}
