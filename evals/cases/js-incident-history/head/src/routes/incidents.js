const express = require("express");
const db = require("../db");

const router = express.Router();

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

function monthRange(value) {
  const match = MONTH_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  return { start: new Date(Date.UTC(year, month, 1)), end: new Date(Date.UTC(year, month + 1, 1)) };
}

router.get("/open", async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT id, title, impact, started_at
         FROM incidents
        WHERE resolved_at IS NULL
        ORDER BY started_at DESC`,
    );
    return res.json({ incidents: rows });
  } catch (err) {
    return next(err);
  }
});

router.get("/", async (req, res) => {
  const range = monthRange(String(req.query.month ?? ""));
  if (!range) {
    return res.status(400).json({ error: "month must be given as YYYY-MM" });
  }

  const { rows } = await db.query(
    `SELECT id, title, impact, started_at, resolved_at
       FROM incidents
      WHERE started_at >= $1 AND started_at < $2
      ORDER BY started_at DESC`,
    [range.start, range.end],
  );
  return res.json({ month: req.query.month, incidents: rows });
});

module.exports = router;
