const path = require("node:path");

module.exports = {
  port: Number(process.env.PORT) || 3000,
  repoDir: path.resolve(process.env.REPO_DIR || "."),
};
