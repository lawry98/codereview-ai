const assert = require("node:assert/strict");
const { test } = require("node:test");
const { fetchWithRetry } = require("../src/retry");

const NO_DELAY = { baseDelayMs: 0 };

function respondWith(...statuses) {
  let calls = 0;
  const send = async () => {
    const status = statuses[Math.min(calls, statuses.length - 1)];
    calls += 1;
    return new Response(null, { status });
  };
  return { send, calls: () => calls };
}

test("returns the first response that is not a gateway error", async () => {
  const { send, calls } = respondWith(503, 200);
  const res = await fetchWithRetry(send, NO_DELAY);
  assert.equal(res.status, 200);
  assert.equal(calls(), 2);
});

test("does not retry other errors", async () => {
  const { send, calls } = respondWith(404);
  const res = await fetchWithRetry(send, NO_DELAY);
  assert.equal(res.status, 404);
  assert.equal(calls(), 1);
});

test("passes the last response through after the final attempt", async () => {
  const { send, calls } = respondWith(503);
  const res = await fetchWithRetry(send, { ...NO_DELAY, attempts: 4 });
  assert.equal(res.status, 503);
  assert.equal(calls(), 4);
});

test("retries failed requests and rethrows the last error", async () => {
  let calls = 0;
  const send = async () => {
    calls += 1;
    throw new TypeError("fetch failed");
  };
  await assert.rejects(fetchWithRetry(send, NO_DELAY), TypeError);
  assert.equal(calls, 3);
});
