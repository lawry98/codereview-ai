const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const { getRates } = require("../src/carrier");

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("maps the carrier's rates", async () => {
  globalThis.fetch = async () =>
    Response.json({ rates: [{ service_code: "express", total_cents: 1299, transit_days: 1 }] });

  const rates = await getRates({ fromPostcode: "10115", toPostcode: "80331", weightGrams: 1200 });

  assert.deepEqual(rates, [{ service: "express", priceCents: 1299, transitDays: 1 }]);
});

test("rejects when the carrier refuses the request", async () => {
  globalThis.fetch = async () => new Response(null, { status: 400 });

  await assert.rejects(getRates({ fromPostcode: "10115", toPostcode: "", weightGrams: 1200 }), /answered 400/);
});
