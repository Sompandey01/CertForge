/**
 * Leitner-style scheduler. Five boxes, fixed intervals in days.
 *
 * Kept as a pure function with no database access so it can be unit tested
 * in isolation and reasoned about without a running Postgres. The route
 * handler is responsible for persistence; this file is responsible for the
 * decision.
 */
export const BOXES = [0, 1, 2, 4, 8, 18];

/**
 * @param {number} box    current box, 0-5
 * @param {number} grade  1 again · 2 hard · 3 good · 4 easy
 * @returns {{box:number, days:number}}
 */
export function schedule(box, grade) {
  const cur = Math.min(Math.max(Number(box) || 0, 0), 5);
  let next;
  if (grade === 1) next = 1;                       // a lapse drops straight back
  else if (grade === 2) next = Math.max(1, cur);   // hard holds position
  else if (grade === 3) next = Math.min(5, cur + 1);
  else next = Math.min(5, cur + 2);                // easy skips a box
  return { box: next, days: BOXES[next] };
}
