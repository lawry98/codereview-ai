/**
 * Client identification for per-network limits. Runs on the server's key are capped by demo credits
 * (`credits.ts`), which hash this identifier (`hashClientIp`) for the per-IP cap, so the raw value is never stored.
 *
 * The check-then-record daily limiter that used to live here (`checkRateLimit` / `recordUsage`) was retired in
 * P2-T11, once `/api/review` and `/api/analyze` both moved to demo credits.
 */

/**
 * Client identifier (the IP address) from request headers, for deployments behind proxies.
 * Precedence: first `x-forwarded-for` entry, then `x-real-ip`, then `cf-connecting-ip` (Cloudflare),
 * else `'unknown-ip'`. Ported unchanged from the original `src/lib/rate-limit.ts`. Header values are untrusted:
 * callers hash the result rather than using it as a store key.
 */
export function getClientIdentifier(headers: Headers): string {
  const forwardedFor = headers.get("x-forwarded-for");
  const realIp = headers.get("x-real-ip");
  const cfConnectingIp = headers.get("cf-connecting-ip");

  if (forwardedFor) {
    // x-forwarded-for can be a comma-separated list, take the first one
    return forwardedFor.split(",")[0].trim();
  }

  if (realIp) {
    return realIp;
  }

  if (cfConnectingIp) {
    return cfConnectingIp;
  }

  return "unknown-ip";
}
