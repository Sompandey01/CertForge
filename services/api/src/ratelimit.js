import Redis from "ioredis";
import { log } from "./lib.js";
import { inc } from "./runtime.js";

/**
 * Fixed-window counter keyed by bucket + user id.
 *
 * Redis is used so the limit is shared by every gateway replica. If Redis is
 * unreachable the limiter degrades to a per-process in-memory map rather than
 * failing requests: a study app losing its rate limit is a smaller problem
 * than a study app refusing to load. That trade-off is deliberate, and is the
 * reason abuse-sensitive limits (the tutor) are ALSO enforced inside
 * tutor-service, which has no fallback.
 */
let redis = null;
if (process.env.REDIS_URL) {
  redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false, enableOfflineQueue: false });
  redis.on("error", e => log("warn", "redis unavailable, falling back to in-memory limits", { err: e.message }));
}
const memory = new Map();

export function limiter(bucket, max, windowSec) {
  return async (req, res, next) => {
    const key = `rl:${bucket}:${req.user?.id || req.ip}:${Math.floor(Date.now() / (windowSec * 1000))}`;
    let count;
    try {
      if (!redis || redis.status !== "ready") throw new Error("no redis");
      count = await redis.incr(key);
      if (count === 1) await redis.expire(key, windowSec);
    } catch {
      const rec = memory.get(key) || 0;
      count = rec + 1;
      memory.set(key, count);
      if (memory.size > 20000) memory.clear();
    }
    res.setHeader("X-RateLimit-Limit", max);
    res.setHeader("X-RateLimit-Remaining", Math.max(0, max - count));
    if (count > max) {
      inc("ratelimit_rejected_total", { bucket });
      return res.status(429).json({ error: `too many ${bucket} requests — wait ${windowSec}s`, retryAfter: windowSec });
    }
    next();
  };
}
