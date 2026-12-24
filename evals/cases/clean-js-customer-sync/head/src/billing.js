const BASE_URL = process.env.BILLING_API_URL || "https://api.billing.example.com";
const TIMEOUT_MS = 10_000;

function apiKey() {
  const key = process.env.BILLING_API_KEY;
  if (!key) {
    throw new Error("BILLING_API_KEY is not set");
  }
  return key;
}

async function request(path, params = {}) {
  const url = new URL(path, BASE_URL);
  url.search = new URLSearchParams(params).toString();

  const res = await fetch(url, {
    headers: { authorization: `Bearer ${apiKey()}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Billing API ${path} answered ${res.status}`);
  }
  return res.json();
}

async function getCustomer(id) {
  return request(`/v1/customers/${encodeURIComponent(id)}`);
}

async function listCustomers({ cursor, limit = 100 } = {}) {
  const params = { limit: String(limit) };
  if (cursor) {
    params.cursor = cursor;
  }
  return request("/v1/customers", params);
}

module.exports = { getCustomer, listCustomers };
