const express = require("express");
const db = require("../db");

const router = express.Router();

const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 2000;

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

router.get("/", async (req, res, next) => {
  const ownerId = parseId(req.query.ownerId);
  if (!ownerId) {
    return res.status(400).json({ error: "ownerId must be a positive integer" });
  }

  try {
    const { rows } = await db.query(
      `SELECT id, name, description, created_at
         FROM projects
        WHERE owner_id = $1
        ORDER BY created_at DESC
        LIMIT 100`,
      [ownerId],
    );
    return res.json({ projects: rows });
  } catch (err) {
    return next(err);
  }
});

router.get("/:id", async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) {
    return res.status(404).json({ error: "Project not found" });
  }

  try {
    const { rows } = await db.query(
      "SELECT id, owner_id, name, description, created_at FROM projects WHERE id = $1",
      [id],
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: "Project not found" });
    }
    return res.json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

router.post("/", async (req, res, next) => {
  const { name, description = "", ownerId } = req.body ?? {};
  const owner = parseId(ownerId);
  if (!owner) {
    return res.status(400).json({ error: "ownerId must be a positive integer" });
  }
  if (typeof name !== "string" || name.trim() === "" || name.length > MAX_NAME_LENGTH) {
    return res.status(400).json({ error: `name is required (at most ${MAX_NAME_LENGTH} characters)` });
  }
  if (typeof description !== "string" || description.length > MAX_DESCRIPTION_LENGTH) {
    return res.status(400).json({ error: `description must be at most ${MAX_DESCRIPTION_LENGTH} characters` });
  }

  try {
    const { rows } = await db.query(
      `INSERT INTO projects (owner_id, name, description)
       VALUES ($1, $2, $3)
       RETURNING id, name, description, created_at`,
      [owner, name.trim(), description],
    );
    return res.status(201).json(rows[0]);
  } catch (err) {
    return next(err);
  }
});

router.delete("/:id", async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) {
    return res.status(404).json({ error: "Project not found" });
  }

  try {
    const { rowCount } = await db.query("DELETE FROM projects WHERE id = $1", [id]);
    if (rowCount === 0) {
      return res.status(404).json({ error: "Project not found" });
    }
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
