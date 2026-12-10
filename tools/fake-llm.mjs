/**
 * A tiny stand-in for a language model, so the tutor's STREAMING path (nginx -> api -> tutor -> model)
 * can be tested in CI with no model, no GPU and no API key. It speaks the OpenAI-compatible protocol
 * (what Groq, OpenRouter and Ollama's /v1 API all speak):
 *
 *   GET /openai/v1/models        POST /openai/v1/chat/completions   (server-sent events)
 *
 * It answers slowly on purpose (one word every FAKE_LLM_DELAY_MS, default 250), which is what lets a
 * test tell "streamed" from "buffered and delivered at the end". The OpenAI-style stream also carries
 * "reasoning" deltas, to prove the tutor never shows them.
 *
 *   node tools/fake-llm.mjs          # 127.0.0.1:11434  (FAKE_LLM_HOST / FAKE_LLM_PORT)
 *   FAKE_LLM_FAIL=429 node ...       # every chat answers 429 with Retry-After: 42 (a used-up free quota)
 *   curl localhost:11434/__last      # the last request the tutor sent, system prompt included
 */
import http from "node:http";

const HOST = process.env.FAKE_LLM_HOST || "127.0.0.1";
const PORT = Number(process.env.FAKE_LLM_PORT || 11434);
const DELAY = Number(process.env.FAKE_LLM_DELAY_MS ?? 250); // 0 = everything at once (what a buffering hop looks like)
const FAIL = process.env.FAKE_LLM_FAIL || "";
const MODEL = process.env.FAKE_LLM_MODEL || "openai/gpt-oss-20b";
const WORDS = ["A ", "pod ", "is ", "the ", "smallest ", "unit."];
const wait = ms => new Promise(r => setTimeout(r, ms));
const seen = [];

http.createServer((req, res) => {
  const json = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.url === "/__last") return json(seen.at(-1) || null);
  if (req.url === "/openai/v1/models") return json({ data: [{ id: MODEL }] });

  let raw = "";
  req.on("data", c => { raw += c; });
  req.on("end", async () => {
    const body = JSON.parse(raw || "{}");
    seen.push({ path: req.url, authorization: req.headers.authorization || null, ...body });

    if (req.url === "/openai/v1/chat/completions") {
      if (FAIL === "429") { res.writeHead(429, { "Content-Type": "application/json", "retry-after": "42" }); return res.end('{"error":{"message":"rate limit"}}'); }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const frame = d => `data: ${JSON.stringify(d)}\n\n`;
      res.write(frame({ choices: [{ delta: { reasoning: "thinking about the question..." } }] }));
      for (const w of WORDS) { res.write(frame({ choices: [{ delta: { content: w } }] })); await wait(DELAY); }
      res.write(frame({ choices: [{ delta: {}, finish_reason: "stop" }] }));
      return res.end("data: [DONE]\n\n");
    }
    json({ error: "unknown endpoint" }, 404);
  });
}).listen(PORT, HOST, () => console.log(`fake llm on ${HOST}:${PORT}`));
