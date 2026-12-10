/**
 * Accounts and tokens. Signing and verifying JWTs, and the one place a password
 * is hashed or compared. (Previously split across a gateway and the progress
 * service so that neither held both halves; in-process, the boundary is the
 * module, and the password hash never leaves this file.)
 */
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const GUEST_ID = /^[0-9a-f-]{36}$/i;

export function createAuth({ pool, config }) {
  const sign = user => jwt.sign(
    { sub: user.id, guest: !!user.is_guest, name: user.display_name },
    config.jwtSecret, { expiresIn: config.tokenTtl, issuer: "certforge" });

  function authenticate(req, res, next) {
    const m = /^Bearer\s+(.+)$/i.exec(req.get("authorization") || "");
    if (!m) return res.status(401).json({ error: "missing bearer token" });
    try {
      const claims = jwt.verify(m[1], config.jwtSecret, { issuer: "certforge" });
      if (!GUEST_ID.test(String(claims.sub))) throw new Error("bad subject");
      req.user = { id: claims.sub, guest: !!claims.guest, name: claims.name };
      next();
    } catch {
      res.status(401).json({ error: "token is invalid or expired" });
    }
  }

  const router = express.Router();

  /* Anonymous start. The app is fully usable with no signup; the guest row is a real user row,
     so upgrading later is an UPDATE rather than a migration. */
  router.post("/guest", async (req, res, next) => {
    try {
      const r = await pool.query(
        `INSERT INTO progress.users (is_guest, display_name) VALUES (TRUE, 'Guest') RETURNING id, display_name, is_guest`);
      const u = r.rows[0];
      res.json({ token: sign(u), user: { id: u.id, guest: true, name: u.display_name } });
    } catch (e) { next(e); }
  });

  router.post("/register", async (req, res, next) => {
    const { email, password, displayName, guestToken } = req.body || {};
    if (typeof email !== "string" || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200)
      return res.status(400).json({ error: "a valid email is required" });
    if (typeof password !== "string" || password.length < 10 || password.length > 200)
      return res.status(400).json({ error: "password must be at least 10 characters" });

    // A valid guest token means: upgrade that row, so every review already recorded survives signup.
    let upgradeId = null;
    if (typeof guestToken === "string") {
      try {
        const claims = jwt.verify(guestToken, config.jwtSecret, { issuer: "certforge" });
        if (claims.guest && GUEST_ID.test(String(claims.sub))) upgradeId = claims.sub;
      } catch { /* an invalid guest token simply means a fresh account */ }
    }

    const client = await pool.connect();
    try {
      const hash = await bcrypt.hash(password, config.bcryptRounds);
      const name = (typeof displayName === "string" && displayName.trim().slice(0, 60)) || "Learner";
      await client.query("BEGIN");
      let user;
      if (upgradeId) {
        const up = await client.query(
          `UPDATE progress.users SET email = $1, password_hash = $2, display_name = $3, is_guest = FALSE
            WHERE id = $4 AND is_guest = TRUE RETURNING id, display_name, is_guest`,
          [email.toLowerCase(), hash, name, upgradeId]);
        user = up.rows[0];
      }
      if (!user) {
        user = (await client.query(
          `INSERT INTO progress.users (email, password_hash, display_name, is_guest)
           VALUES ($1, $2, $3, FALSE) RETURNING id, display_name, is_guest`,
          [email.toLowerCase(), hash, name])).rows[0];
      }
      await client.query("COMMIT");
      res.json({ token: sign(user), user: { id: user.id, guest: false, name: user.display_name } });
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      if (e.code === "23505") return res.status(409).json({ error: "that email is already registered" });
      next(e);
    } finally { client.release(); }
  });

  // Hash compared against a dummy when the email is unknown, so response time does not reveal
  // whether an account exists; the error is identical either way.
  const DUMMY = "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidin";
  router.post("/login", async (req, res, next) => {
    try {
      const { email, password } = req.body || {};
      if (typeof email !== "string" || typeof password !== "string")
        return res.status(400).json({ error: "email and password are required" });
      const row = (await pool.query(
        "SELECT id, display_name, is_guest, password_hash FROM progress.users WHERE email = $1", [email.toLowerCase()])).rows[0];
      const ok = await bcrypt.compare(password, row?.password_hash || DUMMY);
      if (!row || !ok) return res.status(401).json({ error: "email or password is incorrect" });
      await pool.query("UPDATE progress.users SET last_seen_at = now() WHERE id = $1", [row.id]);
      res.json({ token: sign(row), user: { id: row.id, guest: false, name: row.display_name } });
    } catch (e) { next(e); }
  });

  return { router, authenticate, sign };
}
