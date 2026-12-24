const { fetchWithRetry } = require("./retry");

const BASE_URL = process.env.CARRIER_API_URL || "https://api.carrier.example.com";
const TIMEOUT_MS = 5000;

async function getRates({ fromPostcode, toPostcode, weightGrams }) {
  const url = new URL("/v2/rates", BASE_URL);
  url.search = new URLSearchParams({
    from: fromPostcode,
    to: toPostcode,
    weight_grams: String(weightGrams),
  }).toString();

  const res = await fetchWithRetry(() => fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) }));
  if (!res.ok) {
    throw new Error(`Carrier rates answered ${res.status}`);
  }
  const body = await res.json();
  return body.rates.map((rate) => ({
    service: rate.service_code,
    priceCents: rate.total_cents,
    transitDays: rate.transit_days,
  }));
}

module.exports = { getRates };
