const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const express = require("express");
const config = require("../config");

const execFileAsync = promisify(execFile);
const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const { stdout } = await execFileAsync("git", ["tag", "--list", "--sort=-creatordate", "v*"], {
      cwd: config.repoDir,
    });
    return res.json({ tags: stdout.split("\n").filter(Boolean) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
