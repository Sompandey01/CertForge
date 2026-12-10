import { test } from "node:test";
import assert from "node:assert/strict";
import { schedule, BOXES } from "../src/progress/srs.js";

test("a lapse drops straight back to box 1", () => {
  for (const box of [0, 1, 3, 5]) assert.deepEqual(schedule(box, 1), { box: 1, days: 1 });
});

test("hard holds position but never stays at box 0", () => {
  assert.equal(schedule(0, 2).box, 1);
  assert.equal(schedule(3, 2).box, 3);
});

test("good advances one box, easy advances two", () => {
  assert.equal(schedule(1, 3).box, 2);
  assert.equal(schedule(1, 4).box, 3);
});

test("boxes cap at 5", () => {
  assert.equal(schedule(5, 3).box, 5);
  assert.equal(schedule(4, 4).box, 5);
  assert.equal(schedule(5, 4).days, BOXES[5]);
});

test("out-of-range input is clamped rather than trusted", () => {
  assert.equal(schedule(99, 3).box, 5);
  assert.equal(schedule(-4, 3).box, 1);
  assert.equal(schedule(NaN, 3).box, 1);
});

test("intervals grow monotonically", () => {
  for (let i = 1; i < BOXES.length; i++) assert.ok(BOXES[i] > BOXES[i - 1]);
});
