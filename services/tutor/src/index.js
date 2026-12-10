/**
 * certforge-tutor — the only service that talks to a language model.
 *
 * It is deliberately separate from the api, because it has the worst failure modes
 * in the system: slow upstreams, long-lived streams, and the only place untrusted
 * text is handed to a model. Isolating it means an overloaded or hung model cannot
 * starve the api, and the model credentials live in exactly one place.
 *
 * It holds no database credentials and makes no calls to other services. The api
 * sends it the context to ground its answers (exam facts + the learner's scores)
 * in the request body, and buildSystemPrompt() turns that into a prompt.
 */
import express from "express";
import { buildSystemPrompt } from "./prompt.js";
import { resolveProvider } from "./providers/index.js";
import { explain } from "./provider-errors.js";
import { trimHistory } from "./history.js";
import { log, internalOnly, errorHandler } from "./lib.js";
import { shutdownGate, metricsMiddleware, metricsHandler, gracefulShutdown, inc } from "./runtime.js";
import { createThrottle } from "./limits.js";
import Redis from "ioredis";

const PORT = Number(process.env.PORT || 8083);
const PROVIDER = (process.env.TUTOR_PROVIDER || "groq").toLowerCase();
const INTERNAL_KEY = process.env.INTERNAL_KEY || "";

// The default provider is a hosted FREE tier whose token budget is small and shared by every user,
// so the defaults are tight: a short history, and a low per-learner daily allowance so one person
// cannot use up everyone's quota. With a paid key, raise them with the TUTOR_* variables.
const MAX_CHARS = Number(process.env.TUTOR_MAX_CHARS || 1500);   // per message
const MAX_TURNS = Number(process.env.TUTOR_MAX_TURNS || 6);         // messages sent upstream
const INPUT_BUDGET = Number(process.env.TUTOR_MAX_INPUT_CHARS || 6000); // ~1.5K tokens
const PER_MINUTE = Number(process.env.TUTOR_PER_MINUTE || 10);
const PER_DAY = Number(process.env.TUTOR_PER_DAY || 25);
const TIMEOUT_MS = Number(process.env.TUTOR_TIMEOUT_MS || 120000);

let provider;
try {
  provider = resolveProvider(PROVIDER);
} catch (e) {
  console.error(`FATAL: ${e.message}`);
  process.exit(1);
}

const app = express();
app.disable("x-powered-by");
app.use(shutdownGate);
app.use(metricsMiddleware("tutor"));
app.get("/metrics", metricsHandler("tutor"));
app.use(express.json({ limit: "128kb" }));

app.get("/healthz", (req, res) => res.json({ ok: true, service: "tutor", provider: PROVIDER }));
app.get("/readyz", async (req, res) => {
  const h = await provider.health();
  res.status(h.ok ? 200 : 503).json({ ...h, provider: PROVIDER });
});

app.use(internalOnly);

/** The browser asks this before showing the tutor, so a missing model is an
 *  explained state in the UI rather than a failed request mid-conversation. */
app.get("/status", async (req, res) => {
  const h = await provider.health();
  res.json({ provider: PROVIDER, ...h });
});

/* --------------------------------------------------------------- per-user limit */
/* The gateway limits too, but that limit degrades to in-memory when Redis is
   down. This one does not degrade, because it is the last line before a model
   that costs money or CPU. */
let redis = null;
if (process.env.REDIS_URL) {
  redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  redis.on("error", e => log("warn", "redis unavailable, tutor limits are per-process", { err: e.message }));
}
const throttle = createThrottle({ redis, perMinute: PER_MINUTE, perDay: PER_DAY, onFallback: e => log("warn", "redis limit check failed, using per-process limit", { err: e.message }) });

/* --------------------------------------------------------------- chat */
app.post("/chat", async (req, res, next) => {
  const userId = req.get("x-user-id") || "";
  try {
    const trackId = String(req.body?.trackId || "");
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    if (!/^[a-z0-9]{2,20}$/.test(trackId)) return res.status(400).json({ error: "trackId is required" });
    if (!messages.length) return res.status(400).json({ error: "messages[] is required" });

    const gate = await throttle(userId);
    if (gate) { inc("tutor_throttled_total"); return res.status(429).json({ error: gate }); }
    inc("tutor_chat_total", { provider: PROVIDER });

    // Only role and content survive; anything else the client sent is dropped
    // before it can reach the model as a pseudo-instruction.
    const clean = trimHistory(messages, { maxTurns: MAX_TURNS, maxChars: MAX_CHARS, budgetChars: INPUT_BUDGET });
    if (!clean.length || clean[clean.length - 1].role !== "user")
      return res.status(400).json({ error: "the last message must be from the user" });

    // The api supplies the grounding context. It is trusted (it arrives over the internal network
    // with the internal key) but still shape-checked, so a bad payload degrades to "no context".
    const obj = v => (v && typeof v === "object" && !Array.isArray(v)) ? v : null;
    const ctx = obj(req.body?.context?.ctx);
    const summary = obj(req.body?.context?.summary);

    const system = buildSystemPrompt({ ctx, summary, trackId });

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("meta", { provider: PROVIDER, model: provider.model() || "unknown" });

    const ctrl = new AbortController();
    const kill = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    res.on("close", () => { if (!res.writableFinished) ctrl.abort(); }); // not req: req "close" fires once the body is read

    let wrote = 0;
    try {
      for await (const token of provider.chat({ system, messages: clean, signal: ctrl.signal })) {
        wrote += token.length;
        send("token", { t: token });
        // A runaway model is cut off rather than allowed to fill the page.
        if (wrote > 20000) { send("warn", { message: "response truncated" }); break; }
      }
      send("done", { chars: wrote });
    } catch (err) {
      // A quota or key problem is expected on a free tier, so it is counted, not shouted about in the logs.
      inc("tutor_provider_errors_total", { provider: PROVIDER, status: String(err.status || err.name || "error") });
      log(err.status === 429 ? "warn" : "error", "provider stream failed", { provider: PROVIDER, status: err.status, err: err.message });
      send("error", { message: explain(err, PROVIDER) });
    } finally {
      clearTimeout(kill);
      res.end();
    }
  } catch (e) {
    if (res.headersSent) { res.end(); return; }
    next(e);
  }
});

app.use((req, res) => res.status(404).json({ error: "no such endpoint" }));
app.use(errorHandler("tutor"));

const server = app.listen(PORT, () => log("info", "tutor listening", { port: PORT, provider: PROVIDER }));
gracefulShutdown(server, { name: "tutor", onClose: () => redis?.quit() });
