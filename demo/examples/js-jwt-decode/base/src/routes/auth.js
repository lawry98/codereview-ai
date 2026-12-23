const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const config = require("../config");
const db = require("../db");

const router = express.Router();

router.post("/login", async (req, res, next) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "email and password are required" });
  }

  try {
    const { rows } = await db.query(
      "SELECT id, role, password_hash FROM users WHERE email = $1",
      [email.trim().toLowerCase()],
    );
    const user = rows[0];
    const valid = user ? await bcrypt.compare(password, user.password_hash) : false;
    if (!valid) {
      return res.status(401).json({ error: "Invalid email or password" });
    }

    const token = jwt.sign({ sub: String(user.id), role: user.role }, config.jwtSecret, {
      algorithm: "HS256",
      expiresIn: config.jwtExpiresIn,
      issuer: config.jwtIssuer,
    });
    return res.json({ token, tokenType: "Bearer", expiresIn: config.jwtExpiresIn });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
