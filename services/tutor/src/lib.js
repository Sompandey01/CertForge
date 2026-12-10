export function log(level, msg, extra = {}) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }) + "\n");
}

export function asInt(v, fallback) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Internal services are not routable from outside the compose network, but
 * defence in depth means they also refuse anything without the shared key.
 * Compared with a constant-time comparison so the check cannot be probed
 * byte by byte.
 */
import { timingSafeEqual } from "node:crypto";
const KEY = Buffer.from(process.env.INTERNAL_KEY || "");
export function internalOnly(req, res, next) {
  const got = Buffer.from(req.get("x-internal-key") || "");
  if (KEY.length === 0 || got.length !== KEY.length || !timingSafeEqual(got, KEY)) {
    return res.status(403).json({ error: "forbidden" });
  }
  next();
}

export function errorHandler(service) {
  return (err, req, res, _next) => {
    log("error", "unhandled", { service, requestId: req.get("x-request-id"), err: String(err && err.stack || err) });
    if (res.headersSent) return;
    res.status(500).json({ error: "internal error" });
  };
}
