const express = require("express");
const config = require("./config");
const { searchPlaces } = require("./geocoder");

const MIN_QUERY_LENGTH = 3;
const MAX_QUERY_LENGTH = 200;

const app = express();

app.disable("x-powered-by");

app.get("/places/search", async (req, res, next) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (query.length < MIN_QUERY_LENGTH || query.length > MAX_QUERY_LENGTH) {
    return res
      .status(400)
      .json({ error: `q must be between ${MIN_QUERY_LENGTH} and ${MAX_QUERY_LENGTH} characters` });
  }

  try {
    return res.json({ places: await searchPlaces(query) });
  } catch (err) {
    return next(err);
  }
});

app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`places-api listening on port ${config.port}`);
  });
}

module.exports = app;
