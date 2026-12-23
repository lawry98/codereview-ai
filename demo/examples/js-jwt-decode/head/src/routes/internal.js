const express = require("express");
const db = require("../db");

const router = express.Router();

router.get("/users/:id/usage", async (req, res, next) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(404).json({ error: "User not found" });
  }

  try {
    const { rows } = await db.query(
      `SELECT u.id, COUNT(p.id)::int AS project_count
         FROM users u
         LEFT JOIN projects p ON p.owner_id = u.id
        WHERE u.id = $1
        GROUP BY u.id`,
      [userId],
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }
    return res.json({ userId, projectCount: rows[0].project_count });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
