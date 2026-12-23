const config = require("./config");

const TIMEOUT_MS = 5000;
const RESULT_LIMIT = 5;

async function fetchPlaces(query) {
  const url = new URL("/v1/search", config.geocoderUrl);
  url.search = new URLSearchParams({ q: query, limit: String(RESULT_LIMIT) }).toString();

  const res = await fetch(url, {
    headers: { "x-api-key": config.geocoderKey },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Geocoder answered ${res.status}`);
  }
  const body = await res.json();
  return body.features.map((feature) => ({
    name: feature.properties.label,
    lat: feature.geometry.coordinates[1],
    lon: feature.geometry.coordinates[0],
  }));
}

const cache = new Map();

async function searchPlaces(query) {
  const key = query.toLowerCase();
  if (!cache.has(key)) {
    cache.set(key, await fetchPlaces(query));
  }
  return cache.get(key);
}

module.exports = { searchPlaces };
