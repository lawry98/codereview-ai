const express = require("express");
const incidentRoutes = require("./routes/incidents");

const PORT = Number(process.env.PORT) || 3000;

const app = express();

app.disable("x-powered-by");

app.use("/incidents", incidentRoutes);

app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`status-api listening on port ${PORT}`);
  });
}

module.exports = app;
