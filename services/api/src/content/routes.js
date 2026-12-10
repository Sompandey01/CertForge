/**
 * /api/content/* — read-only, identical for every user, served from memory.
 * Same URLs and response shapes as the old content service, so the frontend is untouched.
 */
import express from "express";
import { asInt, trackId } from "../lib.js";

export function contentRoutes({ store }) {
  const router = express.Router();

  const requireTrack = (req, res, next) => {
    if (!/^[a-z0-9]{2,20}$/.test(req.params.track) || !store.hasTrack(req.params.track))
      return res.status(404).json({ error: "unknown track" });
    next();
  };

  router.get("/tracks", (req, res) => res.json({ tracks: store.catalogue() }));

  router.get("/tracks/:track/cards", trackId, requireTrack, (req, res) => {
    const domain = typeof req.query.domain === "string" ? req.query.domain : null;
    res.json({ cards: store.cards(req.params.track, domain).map(({ id, domain_key, front, back }) => ({ id, domain_key, front, back })) });
  });

  /* Answers are withheld unless the caller explicitly asks. The quiz view asks; the exam view
     does not, so a browser running a mock never holds the key. */
  router.get("/tracks/:track/questions", trackId, requireTrack, (req, res) => {
    const domain = typeof req.query.domain === "string" ? req.query.domain : null;
    const ids = typeof req.query.ids === "string"
      ? req.query.ids.split(",").map(n => asInt(n, 0)).filter(Boolean).slice(0, 200) : null;
    res.json({ questions: store.questions(req.params.track, { domain, ids, withAnswers: req.query.answers === "1" }) });
  });

  router.post("/tracks/:track/exam", trackId, requireTrack, (req, res) => {
    const n = Math.min(Math.max(asInt(req.body?.count, 20), 5), 200);
    res.json({ questions: store.exam(req.params.track, n) });
  });

  /* Grading is server-side: the client posts choices and receives verdicts, so the correct
     answers for an exam in progress are never in the page. */
  router.post("/tracks/:track/grade", trackId, requireTrack, (req, res) => {
    const raw = Array.isArray(req.body?.answers) ? req.body.answers.slice(0, 200) : [];
    const answers = raw
      .map(a => ({ questionId: asInt(a?.questionId, 0), chosen: Array.isArray(a?.chosen) ? a.chosen.map(n => asInt(n, -1)) : [] }))
      .filter(a => a.questionId);
    if (!answers.length) return res.status(400).json({ error: "answers[] is required" });
    res.json(store.grade(req.params.track, answers));
  });

  router.get("/tracks/:track/roadmap", trackId, requireTrack, (req, res) => res.json({ days: store.roadmap(req.params.track) }));
  router.get("/tracks/:track/commands", trackId, requireTrack, (req, res) => res.json({ commands: store.commands(req.params.track) }));

  router.get("/tracks/:track/search", trackId, requireTrack, (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 80);
    if (q.length < 2) return res.json({ cards: [], questions: [], commands: [] });
    res.json(store.search(req.params.track, q));
  });

  router.get("/tracks/:track/context", trackId, requireTrack, (req, res) => res.json(store.context(req.params.track)));

  return router;
}
