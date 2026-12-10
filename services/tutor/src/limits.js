/**
 * Per-user tutor limits: 10 questions a minute and 200 a day.
 *
 * Shared through Redis so the limit holds across replicas. (The previous
 * in-process Map multiplied the limit by the replica count.) If Redis is
 * unreachable the SAME limits are enforced per process instead: the tutor
 * sits in front of something that costs money or CPU, so it must never
 * fall back to "no limit at all".
 */
export function createThrottle({ redis = null, perMinute = 10, perDay = 200, now = Date.now, onFallback = () => {} } = {}) {
  const mem = new Map();

  function viaMemory(userId) {
    const t = now();
    const rec = mem.get(userId) || { hits: [], day: Math.floor(t / 86400000), total: 0 };
    const today = Math.floor(t / 86400000);
    if (rec.day !== today) { rec.day = today; rec.total = 0; }
    rec.hits = rec.hits.filter(h => t - h < 60000);
    if (rec.total >= perDay) return "dayLimit";
    if (rec.hits.length >= perMinute) return "minuteLimit";
    rec.hits.push(t); rec.total++;
    mem.set(userId, rec);
    if (mem.size > 5000) mem.clear();
    return null;
  }

  async function viaRedis(userId) {
    const t = now();
    const minKey = `tutor:m:${userId}:${Math.floor(t / 60000)}`;
    const dayKey = `tutor:d:${userId}:${Math.floor(t / 86400000)}`;
    const [[, m], [, d]] = await redis.multi().incr(minKey).expire(minKey, 60).incr(dayKey).expire(dayKey, 86400)
      .exec().then(r => [r[0], r[2]]);
    if (d > perDay) return "dayLimit";
    if (m > perMinute) return "minuteLimit";
    return null;
  }

  const MESSAGES = {
    dayLimit: "You have reached today's tutor limit for this account.",
    minuteLimit: "Too many questions in a short window — give it a moment."
  };

  /** Resolves to null when allowed, or a human-readable refusal. */
  return async function throttle(userId) {
    let verdict;
    if (redis && redis.status === "ready") {
      try { verdict = await viaRedis(userId); }
      catch (e) { onFallback(e); verdict = viaMemory(userId); }
    } else {
      verdict = viaMemory(userId);
    }
    return verdict ? MESSAGES[verdict] : null;
  };
}
