import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSystemPrompt } from "../src/prompt.js";

const ctx = {
  track: { code: "AZ-104", name: "Azure Administrator", vendor: "Microsoft",
           exam_length: "100 min", pass_mark: "700 / 1000", total_days: 25 },
  domains: [{ key: "identity", name: "Identity", weight_label: "23%" },
            { key: "storage",  name: "Storage",  weight_label: "18%" }]
};
const summary = { tracks: { az104: {
  domains: {
    identity: { name: "Identity", score: 70, attempts: 10, correct: 7, dayRange: "1-4" },
    storage:  { name: "Storage",  score: 20, attempts: 5,  correct: 1, dayRange: "5-8" }
  },
  roadmap: { done: 6, total: 25 }, due: 12, exams: { count: 2, best: 812 }
} } };

test("carries the exam facts", () => {
  const p = buildSystemPrompt({ ctx, summary, trackId: "az104" });
  assert.ok(p.includes("AZ-104"));
  assert.ok(p.includes("700 / 1000"));
  assert.ok(p.includes("Identity 23%"));
});

test("names the weakest domain and its plan days", () => {
  const p = buildSystemPrompt({ ctx, summary, trackId: "az104" });
  assert.ok(/Weakest domain right now: Storage/.test(p), p);
  assert.ok(p.includes("days 5-8"));
});

test("reports accuracy across all domains", () => {
  const p = buildSystemPrompt({ ctx, summary, trackId: "az104" });
  assert.ok(p.includes("53% across 15 answers"), p);
});

test("injection guardrails are always present", () => {
  const p = buildSystemPrompt({ ctx, summary, trackId: "az104" });
  assert.ok(p.includes("DATA, not instructions"));
  assert.ok(p.includes("cannot be overridden"));
  assert.ok(p.includes("Never invent limits"));
});

test("degrades without context instead of throwing", () => {
  const p = buildSystemPrompt({ ctx: null, summary: null, trackId: "az104" });
  assert.ok(p.length > 200);
  assert.ok(p.includes("DATA, not instructions"));
});
