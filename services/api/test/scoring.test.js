import test from "node:test";
import assert from "node:assert/strict";
import { loadStore } from "../src/content/store.js";
import { computeReadiness } from "../src/progress/scoring.js";

const store = loadStore();
const NOW = Date.parse("2026-01-01T00:00:00Z");
const empty = { reviews: [], quiz: [], road: [], streaks: [], exams: [] };

test("a brand-new learner scores 0 everywhere and every card is due", () => {
  const r = computeReadiness(store, empty, NOW);
  assert.equal(r.overall, 0);
  for (const t of store.tracks) {
    assert.equal(r.tracks[t.id].score, 0);
    assert.equal(r.tracks[t.id].due, t.cards.length);
    assert.equal(r.tracks[t.id].roadmap.total, t.total_days);
  }
});

test("cards in box 3+ raise the domain score; due counts only overdue or unseen", () => {
  const t = store.tracks[0], d = t.domains[0];
  const cards = t.cards.filter(c => c.domain_key === d.key);
  const reviews = cards.map(c => ({ card_id: c.id, track_id: t.id, box: 3, due_at: new Date(NOW + 86400000) }));
  const r = computeReadiness(store, { ...empty, reviews }, NOW);
  assert.equal(r.tracks[t.id].domains[d.key].score, 100);
  assert.equal(r.tracks[t.id].domains[d.key].learned, cards.length);
  assert.equal(r.tracks[t.id].due, t.cards.length - cards.length, "reviewed and not yet due leaves the due queue");
});

test("quiz accuracy earns weight only once there is enough of it", () => {
  const t = store.tracks[0], d = t.domains[0];
  const at = (attempts, correct) => computeReadiness(store, { ...empty, quiz: [{ track_id: t.id, domain_key: d.key, attempts, correct }] }, NOW).tracks[t.id].domains[d.key].score;
  assert.equal(at(2, 2), 0, "2 answers: ignored");
  assert.equal(at(3, 3), 30, "3+ answers: 30% weight");
  assert.equal(at(8, 8), 55, "8+ answers: 55% weight");
});

test("roadmap completion is 20% of the track score", () => {
  const t = store.tracks[0];
  const r = computeReadiness(store, { ...empty, road: [{ track_id: t.id, done: t.total_days, days: [] }] }, NOW);
  assert.equal(r.tracks[t.id].score, 20);
});
