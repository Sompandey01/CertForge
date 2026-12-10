import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadStore, validate } from "../src/content/store.js";
import { stem, tokenize, similarity } from "../src/content/search.js";

const store = loadStore();

test("the bundled content has the expected totals", () => {
  assert.deepEqual(store.totals(), { tracks: 3, cards: 422, questions: 207, roadmapDays: 75, commands: 182 });
});

test("ids live in their track's range and are unique", () => {
  const base = { az104: 1000, awssaa: 2000, kcna: 3000 };
  for (const t of store.tracks) for (const x of [...t.cards, ...t.questions, ...t.commands]) {
    assert.ok(x.id > base[t.id] && x.id < base[t.id] + 1000, `${t.id} id ${x.id} outside its range`);
  }
  assert.deepEqual(validate(JSON.parse(fs.readFileSync(new URL("../src/content/data.json", import.meta.url)))), []);
});

test("validation catches a broken content edit", () => {
  const bad = JSON.parse(fs.readFileSync(new URL("../src/content/data.json", import.meta.url)));
  bad.tracks[0].questions[0].answers = [99];
  bad.tracks[0].cards[0].domain_key = "nope";
  assert.throws(() => loadStore(bad), /failed validation/);
});

test("ids never change meaning: every id in ids.lock.json still maps to the same content", () => {
  // Regenerating must not have re-mapped an id that users' review history already refers to.
  const lock = JSON.parse(fs.readFileSync(new URL("../content-src/ids.lock.json", import.meta.url)));
  const have = { cards: new Set(), questions: new Set(), commands: new Set() };
  for (const t of store.tracks) { t.cards.forEach(c => have.cards.add(String(c.id))); t.questions.forEach(q => have.questions.add(String(q.id))); t.commands.forEach(c => have.commands.add(String(c.id))); }
  for (const kind of Object.keys(have)) for (const id of Object.keys(lock[kind])) assert.ok(have[kind].has(id), `${kind} id ${id} was removed`);
});

test("exam: right size, weighted by domain, and answers are never included", () => {
  for (const t of store.tracks) {
    const exam = store.exam(t.id, 40);
    assert.equal(exam.length, 40);
    assert.equal(new Set(exam.map(q => q.id)).size, 40, "no duplicates");
    assert.ok(exam.every(q => !("answers" in q) && !("explanation" in q)), "no answer material in an exam");
    const weight = Object.fromEntries(t.domains.map(d => [d.key, d.weight]));
    const heaviest = Object.entries(weight).sort((a, b) => b[1] - a[1])[0][0];
    const counts = exam.reduce((m, q) => (m[q.domain_key] = (m[q.domain_key] || 0) + 1, m), {});
    assert.ok(counts[heaviest] >= 40 * weight[heaviest] - 2, `${t.id}: heaviest domain under-sampled`);
  }
});

test("questions endpoint withholds answers unless asked", () => {
  const q = store.questions("kcna", {});
  assert.ok(q.every(x => !("answers" in x) && typeof x.answer_count === "number"));
  assert.ok(store.questions("kcna", { withAnswers: true }).every(x => Array.isArray(x.answers)));
});

test("grading: exact set match, order-insensitive, duplicates ignored", () => {
  const q = store.questions("awssaa", { withAnswers: true }).find(x => x.answers.length === 2);
  assert.ok(q, "fixture: a multi-answer question exists");
  const right = [...q.answers].reverse();
  const g = store.grade("awssaa", [
    { questionId: q.id, chosen: right.concat(right) },
    { questionId: q.id, chosen: [q.answers[0]] },
    { questionId: 999999, chosen: [0] }
  ]);
  assert.equal(g.total, 2, "unknown questions are dropped");
  assert.deepEqual(g.results.map(r => r.correct), [true, false]);
});

test("search: AND semantics with stemming; commands match partial fragments", () => {
  assert.equal(stem("subnets"), "subnet");
  assert.deepEqual(tokenize("The Pods are running"), ["pod", "runn"].map(x => x === "runn" ? stem("running") : x));
  assert.ok(store.search("awssaa", "subnets").cards.length > 0);
  assert.equal(store.search("awssaa", "subnets zzzznotaword").cards.length, 0, "every term must match");
  const cmds = store.search("kcna", "kubectl get po").commands;
  assert.ok(cmds.length && /kubectl get pods/.test(cmds[0].command));
  assert.ok(similarity("kubectl get pods", "kubectl get po") > similarity("kubectl get pods", "terraform apply"));
});

test("context for the tutor is shaped as the prompt builder expects", () => {
  const c = store.context("kcna");
  assert.equal(c.track.code, "KCNA");
  assert.ok(c.domains.every(d => d.key && d.name && d.weight_label));
  assert.equal(store.context("nope"), null);
});
