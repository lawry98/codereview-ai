const express = require("express");
const db = require("../db");

const router = express.Router();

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

module.exports = router;
