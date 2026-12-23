const { exec, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const express = require("express");
const config = require("../config");

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const router = express.Router();

const MAX_COMMITS = 500;
const FIELD_SEPARATOR = "\x1f";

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

router.get("/changes", async (req, res, next) => {
  const { from, to = "HEAD" } = req.query;
  if (typeof from !== "string" || from === "" || typeof to !== "string") {
    return res.status(400).json({ error: "from is required and must be a tag or commit" });
  }

  try {
    const { stdout } = await execAsync(
      `git log --no-merges --max-count=${MAX_COMMITS} --format=%H%x1f%an%x1f%aI%x1f%s ${from}..${to}`,
      { cwd: config.repoDir },
    );
    const commits = stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, author, date, subject] = line.split(FIELD_SEPARATOR);
        return { hash, author, date, subject };
      });
    return res.json({ from, to, commits });
  } catch (err) {
    if (err.code === 128) {
      return res.status(404).json({ error: "Unknown tag or commit" });
    }
    return next(err);
  }
});

module.exports = router;
