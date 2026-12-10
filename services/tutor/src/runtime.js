/**
 * Shared runtime plumbing: graceful shutdown and Prometheus metrics.
 *
 * This file is IDENTICAL in all four services (tools/check-runtime-sync.js
 * fails `make test` if the copies drift). It has no dependencies on purpose,
 * so it can be copied rather than published as a package.
 */
const startedAt = Date.now();
let shuttingDown = false;
export const isShuttingDown = () => shuttingDown;

/* ------------------------------------------------------------------ metrics */
const HIST_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
const counters = new Map();   // name -> Map(labelKey -> { labels, value })
const histograms = new Map(); // labelKey -> { labels, counts[], sum, count }

const labelKey = labels => Object.keys(labels).sort().map(k => `${k}=${labels[k]}`).join("|");
const esc = v => String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const labelStr = labels => {
  const keys = Object.keys(labels).sort();
  return keys.length ? "{" + keys.map(k => `${k}="${esc(labels[k])}"`).join(",") + "}" : "";
};

/** Increment a counter. Label values must be low-cardinality (never user ids). */
export function inc(name, labels = {}, by = 1) {
  if (!counters.has(name)) counters.set(name, new Map());
  const series = counters.get(name);
  const k = labelKey(labels);
  const cur = series.get(k) || { labels, value: 0 };
  cur.value += by;
  series.set(k, cur);
}

function observe(labels, seconds) {
  const k = labelKey(labels);
  const h = histograms.get(k) || { labels, counts: HIST_BUCKETS.map(() => 0), sum: 0, count: 0 };
  HIST_BUCKETS.forEach((b, i) => { if (seconds <= b) h.counts[i]++; });
  h.sum += seconds; h.count++;
  histograms.set(k, h);
}

export function metricsMiddleware(service) {
  return (req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on("close", () => {
      const seconds = Number(process.hrtime.bigint() - t0) / 1e9;
      // req.route is only set for matched routes, so unknown paths collapse
      // into one label instead of exploding the series count.
      const route = (req.baseUrl || "") + (req.route?.path || "") || "unmatched";
      inc("http_requests_total", { service, method: req.method, route, status: String(res.statusCode) });
      observe({ service, method: req.method, route }, seconds);
    });
    next();
  };
}

export function renderMetrics(service) {
  const out = [];
  for (const [name, series] of counters) {
    out.push(`# TYPE ${name} counter`);
    for (const { labels, value } of series.values()) out.push(`${name}${labelStr(labels)} ${value}`);
  }
  out.push("# TYPE http_request_duration_seconds histogram");
  for (const { labels, counts, sum, count } of histograms.values()) {
    HIST_BUCKETS.forEach((b, i) => out.push(`http_request_duration_seconds_bucket${labelStr({ ...labels, le: b })} ${counts[i]}`));
    out.push(`http_request_duration_seconds_bucket${labelStr({ ...labels, le: "+Inf" })} ${count}`);
    out.push(`http_request_duration_seconds_sum${labelStr(labels)} ${sum}`);
    out.push(`http_request_duration_seconds_count${labelStr(labels)} ${count}`);
  }
  out.push("# TYPE process_resident_memory_bytes gauge", `process_resident_memory_bytes{service="${service}"} ${process.memoryUsage().rss}`);
  out.push("# TYPE process_uptime_seconds gauge", `process_uptime_seconds{service="${service}"} ${Math.round((Date.now() - startedAt) / 1000)}`);
  out.push("# TYPE certforge_shutting_down gauge", `certforge_shutting_down{service="${service}"} ${shuttingDown ? 1 : 0}`);
  return out.join("\n") + "\n";
}

export const metricsHandler = service => (req, res) =>
  res.type("text/plain; version=0.0.4").send(renderMetrics(service));

/* --------------------------------------------------------- graceful shutdown */
/** While shutting down, /readyz reports 503 so the load balancer drains us. */
export function shutdownGate(req, res, next) {
  if (shuttingDown) {
    res.setHeader("Connection", "close");
    if (req.path === "/readyz") return res.status(503).json({ ok: false, error: "shutting down" });
  }
  next();
}

/**
 * SIGTERM -> stop accepting, let in-flight requests (including tutor SSE
 * streams) finish for up to graceMs, then close pools and exit. ECS sends
 * SIGTERM and waits stopTimeout (default 30s); Kubernetes waits
 * terminationGracePeriodSeconds (default 30s). 25s leaves headroom for both.
 */
export function gracefulShutdown(server, { name, onClose, graceMs = Number(process.env.SHUTDOWN_GRACE_MS || 25000), exit = process.exit } = {}) {
  const say = (msg, extra = {}) =>
    process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level: "info", msg, service: name, ...extra }) + "\n");
  const stop = signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    say("shutdown started", { signal, graceMs });
    server.close(async () => {
      try { await onClose?.(); } catch { /* closing anyway */ }
      say("shutdown complete");
      exit(0);
    });
    server.closeIdleConnections?.();
    setInterval(() => server.closeIdleConnections?.(), 1000).unref();
    setTimeout(() => { say("grace period over, closing remaining connections"); server.closeAllConnections?.(); exit(0); }, graceMs).unref();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  return stop;
}
