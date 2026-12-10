/**
 * Builds the express app. Kept separate from index.js (which owns the process:
 * migrations, listening, signals) so tests can mount the same app on a test port.
 *
 * Request path:  requestId -> shutdown gate -> metrics -> security headers
 *                -> [rate limit] -> [authenticate] -> router
 */
import express from "express";
import { requestId, errorHandler } from "./lib.js";
import { shutdownGate, metricsMiddleware, metricsHandler } from "./runtime.js";
import { limiter } from "./ratelimit.js";
import { createAuth } from "./auth.js";
import { contentRoutes } from "./content/routes.js";
import { progressRoutes } from "./progress/routes.js";
import { tutorRoutes } from "./tutor-proxy.js";

export function createApp({ pool, store, config }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.use(requestId);
  app.use(shutdownGate);
  app.use(metricsMiddleware("api"));
  app.get("/metrics", metricsHandler("api")); // not under /api, so nginx never forwards it to the internet
  app.use(express.json({ limit: "256kb" }));

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
    next();
  });

  /* health: /healthz = the process is up; /readyz = the database answers.
     The tutor is deliberately NOT part of readiness: study works without it, so a
     tutor outage must not take the whole app out of the load balancer. */
  app.get("/healthz", (req, res) => res.json({ ok: true, service: "api" }));
  app.get("/readyz", async (req, res) => {
    try { await pool.query("SELECT 1"); res.json({ ok: true }); }
    catch { res.status(503).json({ ok: false, error: "database unavailable" }); }
  });

  const auth = createAuth({ pool, config });
  // Account endpoints are unauthenticated, so they are limited by client IP to slow password guessing.
  app.use("/api/auth", limiter("auth", 30, 60), auth.router);
  app.get("/api/me", auth.authenticate, (req, res) => res.json({ user: req.user }));

  app.use("/api/content",  auth.authenticate, limiter("content", 120, 60),  contentRoutes({ store }));
  app.use("/api/progress", auth.authenticate, limiter("progress", 240, 60), progressRoutes({ pool, store }));
  app.use("/api/tutor",    auth.authenticate, limiter("tutor", 20, 60),     tutorRoutes({ pool, store, config }));

  app.use((req, res) => res.status(404).json({ error: "no such endpoint" }));
  app.use(errorHandler("api"));
  return app;
}
