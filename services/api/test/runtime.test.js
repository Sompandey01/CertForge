import test from "node:test";
import assert from "node:assert/strict";
import { inc, renderMetrics, shutdownGate, gracefulShutdown, isShuttingDown } from "../src/runtime.js";

test("counters render in Prometheus text format with escaped labels", () => {
  inc("demo_total", { route: '/a"b', bucket: "x" }, 2);
  inc("demo_total", { route: '/a"b', bucket: "x" });
  const text = renderMetrics("gateway");
  assert.match(text, /# TYPE demo_total counter/);
  assert.match(text, /demo_total\{bucket="x",route="\/a\\"b"\} 3/);
  assert.match(text, /certforge_shutting_down\{service="gateway"\} 0/);
});

test("shutdown: stops accepting, closes pools, exits 0; /readyz flips to 503", async () => {
  let closed = 0, exitCode = null, serverClosed = false;
  const server = {
    close(cb) { serverClosed = true; setImmediate(cb); },
    closeIdleConnections() {}, closeAllConnections() {}
  };
  const stop = gracefulShutdown(server, { name: "t", onClose: () => { closed++; }, graceMs: 5000, exit: c => { exitCode = c; } });
  stop("SIGTERM"); stop("SIGTERM");                       // second signal is ignored
  await new Promise(r => setTimeout(r, 20));
  assert.ok(serverClosed); assert.equal(closed, 1); assert.equal(exitCode, 0); assert.ok(isShuttingDown());

  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
  shutdownGate({ path: "/readyz" }, res, () => assert.fail("must not continue"));
  assert.equal(res.code, 503);
  assert.equal(res.headers.Connection, "close");
  let passed = false;
  shutdownGate({ path: "/healthz" }, res, () => { passed = true; });
  assert.ok(passed, "/healthz still answers so the container is not killed early");
});
