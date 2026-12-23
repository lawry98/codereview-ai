const RETRYABLE_STATUSES = new Set([502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffDelay(attempt, baseDelayMs, maxDelayMs) {
  return Math.random() * Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
}

/**
 * Calls `send` (an idempotent request) until it resolves with a response that is not a gateway error, at most
 * `attempts` times. The last attempt's response or error is passed through as is.
 */
async function fetchWithRetry(send, { attempts = 3, baseDelayMs = 200, maxDelayMs = 2000 } = {}) {
  for (let attempt = 1; attempt < attempts; attempt += 1) {
    try {
      const res = await send();
      if (!RETRYABLE_STATUSES.has(res.status)) {
        return res;
      }
      await res.body?.cancel();
    } catch {
      // The request failed (network error or timeout): try again after the delay.
    }
    await sleep(backoffDelay(attempt, baseDelayMs, maxDelayMs));
  }
  return send();
}

module.exports = { fetchWithRetry };
