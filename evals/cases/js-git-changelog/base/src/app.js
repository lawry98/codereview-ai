const express = require("express");
const config = require("./config");
const releaseRoutes = require("./routes/releases");

const app = express();

app.disable("x-powered-by");

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.use("/releases", releaseRoutes);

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
    console.log(`release-notes listening on port ${config.port}`);
  });
}

module.exports = app;
