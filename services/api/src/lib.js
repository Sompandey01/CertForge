import { randomUUID } from "node:crypto";

export function log(level, msg, extra = {}) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }) + "\n");
}

export function asInt(v, fallback) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** Correlates one user action across api, tutor and the logs. */
export function requestId(req, res, next) {
  req.id = req.get("x-request-id") || randomUUID();
  res.setHeader("X-Request-Id", req.id);
  next();
}

export function errorHandler(service) {
  return (err, req, res, _next) => {
    log("error", "unhandled", { service, requestId: req.id, err: String((err && err.stack) || err) });
    if (res.headersSent) return;
    res.status(500).json({ error: "internal error" });
  };
}

/** Track ids appear in many paths; validating the shape once keeps handlers free of regex noise. */
export function trackId(req, res, next) {
  if (!/^[a-z0-9]{2,20}$/.test(req.params.track || "")) return res.status(400).json({ error: "invalid track" });
  next();
}
