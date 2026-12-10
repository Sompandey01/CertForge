import test from "node:test";
import assert from "node:assert/strict";
import { resolveProvider, PROVIDER_NAMES } from "../src/providers/index.js";

test("the two supported providers resolve, each with chat, health and model", () => {
  assert.deepEqual(PROVIDER_NAMES, ["groq", "custom"]);
  for (const name of PROVIDER_NAMES) {
    const p = resolveProvider(name);
    assert.equal(typeof p.chat, "function"); assert.equal(typeof p.health, "function"); assert.equal(typeof p.model, "function");
  }
});

test("an unknown provider fails loudly and lists the valid ones", () => {
  assert.throws(() => resolveProvider("nope"), /must be one of groq, custom; got "nope"/);
});

test("providers without a dedicated adapter explain what to use instead", () => {
  assert.throws(() => resolveProvider("ollama"), /custom.*LLM_BASE_URL=http:\/\/host\.docker\.internal:11434\/v1/);
  assert.throws(() => resolveProvider("anthropic"), /custom/);
});
