import test from "node:test";
import assert from "node:assert/strict";
import { createThrottle } from "../src/limits.js";

test("in-process fallback enforces 10/min then refuses", async () => {
  let t = 1_000_000_000_000;
  const throttle = createThrottle({ now: () => t });
  for (let i = 0; i < 10; i++) assert.equal(await throttle("u1"), null);
  assert.match(await throttle("u1"), /short window/);
  assert.equal(await throttle("u2"), null, "limits are per user");
  t += 61_000;
  assert.equal(await throttle("u1"), null, "window slides");
});

test("daily cap applies and resets the next day", async () => {
  let t = 1_000_000_000_000;
  const throttle = createThrottle({ now: () => t, perMinute: 1000, perDay: 5 });
  for (let i = 0; i < 5; i++) assert.equal(await throttle("u"), null);
  assert.match(await throttle("u"), /today's tutor limit/);
  t += 86_400_000;
  assert.equal(await throttle("u"), null);
});

function fakeRedis(counts) {
  return {
    status: "ready",
    multi() {
      const ops = [];
      const chain = {
        incr: k => { ops.push(["incr", k]); return chain; },
        expire: () => { ops.push(["expire"]); return chain; },
        exec: async () => ops.map(([op, k]) => op === "incr" ? [null, (counts[k] = (counts[k] || 0) + 1)] : [null, 1])
      };
      return chain;
    }
  };
}

test("with Redis, the count is shared by every replica", async () => {
  const counts = {};
  const a = createThrottle({ redis: fakeRedis(counts), now: () => 5 });
  const b = createThrottle({ redis: fakeRedis(counts), now: () => 5 });   // a second replica
  for (let i = 0; i < 5; i++) assert.equal(await a("u"), null);
  for (let i = 0; i < 5; i++) assert.equal(await b("u"), null);
  assert.match(await a("u"), /short window/, "11th request is refused no matter which replica serves it");
});

test("if Redis throws, limits still apply per process (never 'no limit')", async () => {
  const broken = { status: "ready", multi() { throw new Error("boom"); } };
  let fell = 0;
  const throttle = createThrottle({ redis: broken, onFallback: () => fell++ });
  for (let i = 0; i < 10; i++) assert.equal(await throttle("u"), null);
  assert.match(await throttle("u"), /short window/);
  assert.ok(fell > 0);
});
