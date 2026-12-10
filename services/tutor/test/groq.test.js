import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chat, health, model } from "../src/providers/groq.js";
import { ProviderError, explain } from "../src/provider-errors.js";

let server, mode, seen, modelsHits;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/v1/models") {
      modelsHits++;
      if (mode === "401") { res.writeHead(401); return res.end("{}"); }
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ data: [{ id: "openai/gpt-oss-20b" }, { id: "openai/gpt-oss-120b" }] }));
    }
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", async () => {
      seen = { path: req.url, headers: req.headers, body: JSON.parse(raw || "{}") };
      if (mode === "429") { res.writeHead(429, { "retry-after": "42" }); return res.end('{"error":{"message":"rate limit"}}'); }
      if (mode === "413") { res.writeHead(413); return res.end("{}"); }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const frame = d => `data: ${JSON.stringify(d)}\n\n`;
      if (mode === "reasoning") {
        res.write(frame({ choices: [{ delta: { reasoning: "let me think about pods..." } }] }));
        res.write(frame({ choices: [{ delta: { content: "A pod " } }] }));
        res.write(frame({ choices: [{ delta: { reasoning: "more thinking" } }] }));
        res.write(frame({ choices: [{ delta: { content: "is the smallest unit." }, finish_reason: "stop" }] }));
        return res.end("data: [DONE]\n\n");
      }
      if (mode === "split") { // one event cut in the middle of a line, as a real network can do
        const text = frame({ choices: [{ delta: { content: "split-ok" } }] });
        res.write(text.slice(0, 20)); await new Promise(r => setTimeout(r, 30)); res.write(text.slice(20));
        return res.end("data: [DONE]\n\n");
      }
      if (mode === "midstream-error") {
        res.write(frame({ choices: [{ delta: { content: "partial " } }] }));
        return res.end(frame({ error: { code: 503, message: "overloaded" } }));
      }
      res.write(frame({ choices: [{ delta: { content: "ok" } }] }));
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  process.env.GROQ_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.GROQ_API_KEY = "test-key";
  delete process.env.GROQ_MODEL;
});
after(() => { server.closeAllConnections?.(); server.close(); });

const collect = async (opts = {}) => {
  let out = "";
  for await (const t of chat({ system: "SYSTEM RULES", messages: [{ role: "user", content: "what is a pod?" }], ...opts })) out += t;
  return out;
};

test("only the answer is streamed; the model's reasoning is never shown", async () => {
  mode = "reasoning";
  assert.equal(await collect(), "A pod is the smallest unit.");
});

test("the request is shaped for a gpt-oss model on Groq", async () => {
  mode = "ok"; await collect();
  assert.equal(seen.path, "/v1/chat/completions");
  assert.equal(seen.headers.authorization, "Bearer test-key");
  assert.deepEqual(seen.body.messages[0], { role: "system", content: "SYSTEM RULES" });
  assert.deepEqual(seen.body.messages[1], { role: "user", content: "what is a pod?" });
  assert.equal(seen.body.model, "openai/gpt-oss-20b");
  assert.equal(seen.body.stream, true);
  assert.equal(seen.body.reasoning_effort, "low");
  assert.equal(seen.body.include_reasoning, false);
  assert.equal(seen.body.max_completion_tokens, 700, "output is capped: the free token budget is shared by everyone");
  assert.equal(model(), "openai/gpt-oss-20b");
});

test("another model name is honoured, and reasoning options are not sent to models that may reject them", async () => {
  process.env.GROQ_MODEL = "llama-3.3-70b-versatile";
  mode = "ok"; await collect();
  assert.equal(seen.body.model, "llama-3.3-70b-versatile");
  assert.ok(!("reasoning_effort" in seen.body) && !("include_reasoning" in seen.body));
  process.env.GROQ_MODEL = "openai/gpt-oss-120b";
  await collect();
  assert.equal(seen.body.reasoning_effort, "low", "the larger gpt-oss model gets the same options");
  delete process.env.GROQ_MODEL;
});

test("an event split across network chunks is still parsed", async () => {
  mode = "split";
  assert.equal(await collect(), "split-ok");
});

test("a rate-limit response becomes a ProviderError that carries Retry-After", async () => {
  mode = "429";
  await assert.rejects(collect(), e => e instanceof ProviderError && e.status === 429 && e.retryAfterSeconds === 42);
});

test("errors are explained to the learner in one safe sentence", () => {
  assert.match(explain(new ProviderError(429, "x", 42), "groq"), /quota.*about 1 minute/);
  assert.match(explain(new ProviderError(429, "x", null), "groq"), /later today/);
  assert.match(explain(new ProviderError(429, "x", 90000), "groq"), /later today/);
  assert.match(explain(new ProviderError(413, "x"), "groq"), /too long/);
  assert.match(explain(new ProviderError(401, "secret-internal-detail"), "groq"), /API key/);
  assert.doesNotMatch(explain(new ProviderError(500, "secret-internal-detail"), "groq"), /secret-internal-detail/);
  assert.match(explain(Object.assign(new Error("x"), { name: "AbortError" }), "groq"), /too long/);
});

test("an error in the middle of a stream is raised, after the part already delivered", async () => {
  mode = "midstream-error";
  const got = [];
  await assert.rejects(async () => { for await (const t of chat({ system: "s", messages: [{ role: "user", content: "q" }] })) got.push(t); },
    e => e instanceof ProviderError && e.status === 503);
  assert.deepEqual(got, ["partial "]);
});

test("a missing key fails fast, before any network call", async () => {
  const key = process.env.GROQ_API_KEY; delete process.env.GROQ_API_KEY;
  await assert.rejects(collect(), e => e instanceof ProviderError && e.status === 401);
  assert.deepEqual(await health(), { ok: false, model: "openai/gpt-oss-20b", error: "GROQ_API_KEY is not set" });
  process.env.GROQ_API_KEY = key;
});

test("health: ok, cached so /status polling does not spend provider requests, then re-checked when config changes", async () => {
  mode = "ok"; process.env.GROQ_API_KEY = "health-key-1"; modelsHits = 0;
  assert.deepEqual(await health(), { ok: true, model: "openai/gpt-oss-20b" });
  await health(); await health();
  assert.equal(modelsHits, 1, "three polls, one request");
  process.env.GROQ_API_KEY = "health-key-2";
  await health();
  assert.equal(modelsHits, 2, "a changed key is checked again");
});

test("health: a rejected key and an unavailable model are reported plainly", async () => {
  mode = "401"; process.env.GROQ_API_KEY = "health-key-3";
  assert.equal((await health()).error, "the API key was rejected");
  mode = "ok"; process.env.GROQ_API_KEY = "health-key-4"; process.env.GROQ_MODEL = "no/such-model";
  assert.match((await health()).error, /not available to this key/);
  delete process.env.GROQ_MODEL;
});

test("health: an unreachable provider is reported, not thrown", async () => {
  const base = process.env.GROQ_BASE_URL;
  process.env.GROQ_BASE_URL = "http://127.0.0.1:1/v1"; process.env.GROQ_API_KEY = "health-key-5";
  assert.equal((await health()).error, "the provider could not be reached");
  process.env.GROQ_BASE_URL = base;
});

test("cancelling the request cancels the upstream call", async () => {
  mode = "ok";
  const ctrl = new AbortController(); ctrl.abort();
  await assert.rejects(collect({ signal: ctrl.signal }), e => e.name === "AbortError");
});
