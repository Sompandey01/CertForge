/**
 * /api/progress/* — everything specific to one learner. The only writer.
 * Identity comes from the verified token (req.user.id); there is no header to spoof.
 * Static facts (card text, domains) come from the bundled content, so every query
 * here touches only the user's own rows.
 */
import express from "express";
import { asInt, trackId } from "../lib.js";
import { schedule, BOXES } from "./srs.js";
import { readiness } from "./scoring.js";

const TRACK = /^[a-z0-9]{2,20}$/;

export function progressRoutes({ pool, store }) {
  const router = express.Router();

  /* ------------------------------------------------------------ flashcards */
  router.get("/due/:track", trackId, async (req, res, next) => {
    try {
      const limit = Math.min(Math.max(asInt(req.query.limit, 40), 1), 200);
      const domain = typeof req.query.domain === "string" ? req.query.domain : null;
      const reviews = new Map((await pool.query(
        "SELECT card_id, box, seen, starred, due_at FROM progress.card_reviews WHERE user_id = $1 AND track_id = $2",
        [req.user.id, req.params.track])).rows.map(r => [r.card_id, r]));

      // A card with no review row has never been seen, which is what makes "everything is due on day one" work.
      const now = Date.now();
      const rows = [];
      for (const c of store.cards(req.params.track, domain)) {
        const r = reviews.get(c.id);
        if (r && new Date(r.due_at).getTime() > now) continue;
        rows.push({ id: c.id, domain_key: c.domain_key, front: c.front, back: c.back,
          box: r?.box ?? 0, seen: r?.seen ?? 0, starred: r?.starred ?? false, due_at: r?.due_at ?? null });
      }
      rows.sort((a, b) => {
        if ((a.due_at === null) !== (b.due_at === null)) return a.due_at === null ? -1 : 1; // unseen first
        if (a.due_at && b.due_at && a.due_at - b.due_at) return a.due_at - b.due_at;         // then oldest due
        return a.id - b.id;
      });
      res.json({ cards: rows.slice(0, limit), boxes: BOXES });
    } catch (e) { next(e); }
  });

  router.get("/starred/:track", trackId, async (req, res, next) => {
    try {
      const rows = (await pool.query(
        "SELECT card_id, box, seen, starred FROM progress.card_reviews WHERE user_id = $1 AND track_id = $2 AND starred",
        [req.user.id, req.params.track])).rows;
      const byCard = new Map(store.cards(req.params.track).map(c => [c.id, c]));
      const cards = rows.filter(r => byCard.has(r.card_id)).sort((a, b) => a.card_id - b.card_id).map(r => {
        const c = byCard.get(r.card_id);
        return { id: c.id, domain_key: c.domain_key, front: c.front, back: c.back, box: r.box, seen: r.seen, starred: r.starred };
      });
      res.json({ cards });
    } catch (e) { next(e); }
  });

  router.post("/reviews", async (req, res, next) => {
    try {
      const cardId = asInt(req.body?.cardId, 0);
      const grade = asInt(req.body?.grade, 0);
      const track = String(req.body?.trackId || "");
      if (!cardId || grade < 1 || grade > 4 || !TRACK.test(track))
        return res.status(400).json({ error: "cardId, trackId and a grade of 1-4 are required" });
      if (!store.hasCard(track, cardId)) return res.status(400).json({ error: "unknown card" });

      const cur = (await pool.query(
        "SELECT box, lapses FROM progress.card_reviews WHERE user_id = $1 AND card_id = $2",
        [req.user.id, cardId])).rows[0] || { box: 0, lapses: 0 };
      const next_ = schedule(cur.box, grade);
      const r = (await pool.query(
        `INSERT INTO progress.card_reviews (user_id, card_id, track_id, box, due_at, seen, lapses, updated_at)
         VALUES ($1, $2, $3, $4, now() + ($5 || ' days')::interval, 1, $6, now())
         ON CONFLICT (user_id, card_id) DO UPDATE
           SET box = EXCLUDED.box, due_at = EXCLUDED.due_at,
               seen = progress.card_reviews.seen + 1,
               lapses = progress.card_reviews.lapses + $6, updated_at = now()
         RETURNING box, due_at, seen, lapses`,
        [req.user.id, cardId, track, next_.box, next_.days, grade === 1 ? 1 : 0])).rows[0];

      // Failed four or more times = a leech: the card is probably the problem, not the learner.
      res.json({ ...r, leech: r.lapses >= 4 });
    } catch (e) { next(e); }
  });

  router.post("/star", async (req, res, next) => {
    try {
      const cardId = asInt(req.body?.cardId, 0);
      const track = String(req.body?.trackId || "");
      const starred = !!req.body?.starred;
      if (!cardId || !TRACK.test(track)) return res.status(400).json({ error: "cardId and trackId are required" });
      if (!store.hasCard(track, cardId)) return res.status(400).json({ error: "unknown card" });
      await pool.query(
        `INSERT INTO progress.card_reviews (user_id, card_id, track_id, starred) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, card_id) DO UPDATE SET starred = $4, updated_at = now()`,
        [req.user.id, cardId, track, starred]);
      res.json({ ok: true, starred });
    } catch (e) { next(e); }
  });

  /* ------------------------------------------------------------ questions */
  router.post("/answers", async (req, res, next) => {
    const items = Array.isArray(req.body?.answers) ? req.body.answers.slice(0, 200) : [];
    const track = String(req.body?.trackId || "");
    if (!items.length || !TRACK.test(track)) return res.status(400).json({ error: "trackId and answers[] are required" });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const streak = (await client.query(
        "SELECT current, best FROM progress.streaks WHERE user_id = $1 AND track_id = $2", [req.user.id, track])).rows[0] || { current: 0, best: 0 };

      for (const a of items) {
        const qid = asInt(a?.questionId, 0);
        // The domain comes from the bundled content, never from the client.
        const dom = store.domainOfQuestion(track, qid);
        if (!dom) continue;
        const ok = !!a.correct;
        await client.query(
          `INSERT INTO progress.question_attempts (user_id, question_id, track_id, domain_key, attempts, correct, in_drill_pool, updated_at)
           VALUES ($1, $2, $3, $4, 1, $5, $6, now())
           ON CONFLICT (user_id, question_id) DO UPDATE
             SET attempts = progress.question_attempts.attempts + 1,
                 correct  = progress.question_attempts.correct + $5,
                 in_drill_pool = $6, updated_at = now()`,
          [req.user.id, qid, track, dom, ok ? 1 : 0, !ok]);
        streak.current = ok ? streak.current + 1 : 0;
        if (streak.current > streak.best) streak.best = streak.current;
      }
      await client.query(
        `INSERT INTO progress.streaks (user_id, track_id, current, best) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, track_id) DO UPDATE SET current = $3, best = GREATEST(progress.streaks.best, $4)`,
        [req.user.id, track, streak.current, streak.best]);
      await client.query("COMMIT");
      res.json({ ok: true, streak });
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); next(e); }
    finally { client.release(); }
  });

  /* The drill pool is every question the learner most recently got wrong, topped up from
     their weakest domains so a drill is never too short. */
  router.get("/drill/:track", trackId, async (req, res, next) => {
    try {
      const limit = Math.min(Math.max(asInt(req.query.limit, 12), 1), 60);
      const track = req.params.track;
      let ids = (await pool.query(
        `SELECT question_id FROM progress.question_attempts
          WHERE user_id = $1 AND track_id = $2 AND in_drill_pool ORDER BY updated_at DESC LIMIT $3`,
        [req.user.id, track, limit])).rows.map(r => r.question_id);

      if (ids.length < limit) {
        const agg = new Map((await pool.query(
          `SELECT domain_key, SUM(correct)::float8 AS c, SUM(attempts)::float8 AS a
             FROM progress.question_attempts WHERE user_id = $1 AND track_id = $2 GROUP BY domain_key`,
          [req.user.id, track])).rows.map(r => [r.domain_key, r.a ? r.c / r.a : 0]));
        const weakest = [...store.domains(track)].sort((x, y) => (agg.get(x.key) ?? 0) - (agg.get(y.key) ?? 0));
        for (const d of weakest) {
          if (ids.length >= limit) break;
          ids = ids.concat(store.sampleQuestionIds(track, d.key, ids, limit - ids.length));
        }
      }
      res.json({ questionIds: ids.slice(0, limit) });
    } catch (e) { next(e); }
  });

  /* ------------------------------------------------------------ exams */
  router.post("/exams", async (req, res, next) => {
    try {
      const track = String(req.body?.trackId || "");
      const count = asInt(req.body?.questionCount, 0);
      const correct = asInt(req.body?.correct, 0);
      const seconds = Math.min(Math.max(asInt(req.body?.seconds, 0), 0), 86400);
      const byDomain = (req.body?.byDomain && typeof req.body.byDomain === "object") ? req.body.byDomain : {};
      if (!TRACK.test(track) || count < 1 || count > 200 || correct < 0 || correct > count)
        return res.status(400).json({ error: "invalid exam payload" });

      const scaled = Math.round(100 + (correct / count) * 900); // computed here, never trusted from the client
      const r = (await pool.query(
        `INSERT INTO progress.exam_attempts (user_id, track_id, question_count, correct, scaled, seconds, by_domain)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, scaled, taken_at`,
        [req.user.id, track, count, correct, scaled, seconds, JSON.stringify(byDomain)])).rows[0];
      res.json(r);
    } catch (e) { next(e); }
  });

  router.get("/exams/:track", trackId, async (req, res, next) => {
    try {
      const rows = (await pool.query(
        `SELECT id, question_count, correct, scaled, seconds, by_domain, taken_at
           FROM progress.exam_attempts WHERE user_id = $1 AND track_id = $2 ORDER BY taken_at DESC LIMIT 25`,
        [req.user.id, req.params.track])).rows;
      res.json({ exams: rows });
    } catch (e) { next(e); }
  });

  /* ------------------------------------------------------------ roadmap */
  router.put("/roadmap/:track/:day", trackId, async (req, res, next) => {
    try {
      const day = asInt(req.params.day, 0);
      if (day < 1 || day > 400) return res.status(400).json({ error: "invalid day" });
      if (req.body?.complete === false) {
        await pool.query("DELETE FROM progress.roadmap_progress WHERE user_id = $1 AND track_id = $2 AND day = $3",
          [req.user.id, req.params.track, day]);
        return res.json({ day, complete: false });
      }
      await pool.query(
        "INSERT INTO progress.roadmap_progress (user_id, track_id, day) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [req.user.id, req.params.track, day]);
      res.json({ day, complete: true });
    } catch (e) { next(e); }
  });

  /* One call returns everything the dashboard, the rail and the 3D hero need. Readiness is
     computed here so the browser and the tutor can never disagree about how well the learner is doing. */
  router.get("/summary", async (req, res, next) => {
    try { res.json(await readiness(pool, store, req.user.id)); } catch (e) { next(e); }
  });

  router.delete("/all", async (req, res, next) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const t of ["card_reviews", "question_attempts", "exam_attempts", "roadmap_progress", "streaks"])
        await client.query(`DELETE FROM progress.${t} WHERE user_id = $1`, [req.user.id]);
      await client.query("COMMIT");
      res.json({ ok: true });
    } catch (e) { await client.query("ROLLBACK").catch(() => {}); next(e); }
    finally { client.release(); }
  });

  return router;
}
