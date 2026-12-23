const express = require("express");
const config = require("./config");
const { requireApiKey, requireUser } = require("./middleware/auth");
const authRoutes = require("./routes/auth");
const internalRoutes = require("./routes/internal");
const projectRoutes = require("./routes/projects");

const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.use("/auth", authRoutes);
app.use("/projects", requireUser, projectRoutes);
app.use("/internal", requireApiKey, internalRoutes);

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
    console.log(`projects-api listening on port ${config.port}`);
  });
}

module.exports = app;
