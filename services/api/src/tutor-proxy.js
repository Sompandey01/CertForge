/**
 * /api/tutor/* — the api's only outbound dependency.
 *
 * The tutor service holds the model credentials and has NO database access and no
 * knowledge of the schema. So the api (which has both) assembles the context —
 * exam facts from the bundled content, the learner's scores from the database —
 * and hands it over in the request body. buildSystemPrompt() in the tutor is a
 * pure function of exactly those two inputs.
 */
import express from "express";
import { log } from "./lib.js";
import { readiness } from "./progress/scoring.js";

export function tutorRoutes({ pool, store, config }) {
  const router = express.Router();
  const headers = req => ({
    "Content-Type": "application/json",
    "X-Internal-Key": config.internalKey,
    "X-User-Id": req.user.id,
    "X-Request-Id": req.id
  });

  /* The browser asks this before showing the tutor, so a missing model is an explained state. */
  router.get("/status", async (req, res) => {
    try {
      const r = await fetch(config.tutorUrl + "/status", { headers: headers(req), signal: AbortSignal.timeout(5000) });
      res.status(r.status).type("application/json").send(await r.text());
    } catch {
      res.status(502).json({ error: "the tutor service is unreachable" });
    }
  });

  router.post("/chat", async (req, res, next) => {
    const trackId = String(req.body?.trackId || "");
    if (!/^[a-z0-9]{2,20}$/.test(trackId)) return res.status(400).json({ error: "trackId is required" });
    if (!Array.isArray(req.body?.messages) || !req.body.messages.length) return res.status(400).json({ error: "messages[] is required" });

    // If the learner-score lookup fails the tutor still answers, with less context:
    // a degraded tutor beats no tutor.
    const summary = await readiness(pool, store, req.user.id).catch(e => { log("warn", "summary lookup failed", { err: e.message }); return null; });
    const ctx = store.context(trackId);

    // `res` closing before we have finished writing means the browser went away.
    // (req 'close' fires as soon as the request body is read, so it cannot be used for this.)
    const ctrl = new AbortController();
    res.on("close", () => { if (!res.writableFinished) ctrl.abort(); });
    const headerTimer = setTimeout(() => ctrl.abort(), 30000); // time allowed to START answering

    try {
      const upstream = await fetch(config.tutorUrl + "/chat", {
        method: "POST", headers: headers(req), signal: ctrl.signal,
        body: JSON.stringify({ trackId, messages: req.body.messages, context: { ctx, summary } })
      });
      clearTimeout(headerTimer);

      if (!(upstream.headers.get("content-type") || "").includes("text/event-stream"))
        return res.status(upstream.status).type("application/json").send(await upstream.text());

      // Server-sent events are piped chunk by chunk so the tutor streams instead of buffering a whole answer.
      res.status(upstream.status);
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
      const reader = upstream.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (e) {
      clearTimeout(headerTimer);
      if (res.headersSent) return res.end();
      if (e.name === "AbortError") return res.status(504).json({ error: "the tutor timed out" });
      if (e.cause?.code === "ECONNREFUSED" || e.name === "TypeError") return res.status(502).json({ error: "the tutor service is unreachable" });
      next(e);
    }
  });

  return router;
}
