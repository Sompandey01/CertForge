import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chat, health, model } from "../src/providers/custom.js";

let server, seen;
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/v1/models") { res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ data: [{ id: "llama3.2:3b" }] })); }
    let raw = ""; req.on("data", c => { raw += c; });
    req.on("end", () => {
      seen = { path: req.url, auth: req.headers.authorization, body: JSON.parse(raw || "{}") };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "hello from a custom provider" } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.LLM_API_KEY = "any-value";
  process.env.LLM_MODEL = "llama3.2:3b";
});
after(() => { server.closeAllConnections?.(); server.close(); });

test("the custom provider is driven entirely by LLM_* settings (this is how a local Ollama would be used)", async () => {
  let out = "";
  for await (const t of chat({ system: "s", messages: [{ role: "user", content: "hi" }] })) out += t;
  assert.equal(out, "hello from a custom provider");
  assert.equal(seen.path, "/v1/chat/completions");
  assert.equal(seen.auth, "Bearer any-value");
  assert.equal(seen.body.model, "llama3.2:3b");
  assert.ok(!("reasoning_effort" in seen.body), "no Groq-specific options are sent to a generic provider");
  assert.equal(model(), "llama3.2:3b");
  assert.deepEqual(await health(), { ok: true, model: "llama3.2:3b" });
});

test("without a base URL the provider says what to set, instead of guessing", async () => {
  const base = process.env.LLM_BASE_URL; delete process.env.LLM_BASE_URL;
  assert.deepEqual(await health(), { ok: false, model: "llama3.2:3b", error: "LLM_BASE_URL is not set" });
  process.env.LLM_BASE_URL = base;
});
