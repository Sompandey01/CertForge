/**
 * Readiness scoring. Static facts (domains, how many cards each holds) come from
 * the bundled content; the learner's facts come from a handful of small queries.
 * The arithmetic is a pure function so it can be tested without a database.
 *
 * Per domain:
 *     cardPart = cards in box 3+ / cards in domain
 *     quizPart = correct answers / total answers
 *     w        = 0.55 at 8+ answers, 0.30 at 3+, else 0
 *     score    = (1-w)*cardPart + w*quizPart
 *
 * The question signal only earns weight once there is enough of it to mean
 * something, so one lucky answer cannot move the bar.
 *
 * Per track: weighted mean of domain scores (80%) + roadmap completion (20%),
 * because finishing the labs is genuinely part of being ready.
 */
export async function loadFacts(pool, userId) {
  const [reviews, quiz, road, streaks, exams] = await Promise.all([
    pool.query("SELECT card_id, track_id, box, due_at FROM progress.card_reviews WHERE user_id = $1", [userId]),
    pool.query(
      `SELECT track_id, domain_key, SUM(attempts)::int AS attempts, SUM(correct)::int AS correct
         FROM progress.question_attempts WHERE user_id = $1 GROUP BY track_id, domain_key`, [userId]),
    pool.query(
      `SELECT track_id, count(*)::int AS done, array_agg(day ORDER BY day) AS days
         FROM progress.roadmap_progress WHERE user_id = $1 GROUP BY track_id`, [userId]),
    pool.query("SELECT track_id, current, best FROM progress.streaks WHERE user_id = $1", [userId]),
    pool.query(
      `SELECT track_id, count(*)::int AS n, MAX(scaled)::int AS best_scaled
         FROM progress.exam_attempts WHERE user_id = $1 GROUP BY track_id`, [userId])
  ]);
  return { reviews: reviews.rows, quiz: quiz.rows, road: road.rows, streaks: streaks.rows, exams: exams.rows };
}

export function computeReadiness(store, facts, now = Date.now()) {
  const out = { tracks: {}, overall: 0 };
  const find = (rows, pred) => rows.find(pred) || {};

  for (const t of store.tracks) {
    const reviewOf = new Map(facts.reviews.filter(r => r.track_id === t.id).map(r => [r.card_id, r]));
    const domScores = {};
    let weighted = 0;

    for (const d of t.domains) {
      const cards = t.cards.filter(c => c.domain_key === d.key);
      const learned = cards.filter(c => (reviewOf.get(c.id)?.box ?? 0) >= 3).length;
      const q = find(facts.quiz, r => r.track_id === t.id && r.domain_key === d.key);
      const cardPart = cards.length ? learned / cards.length : 0;
      const attempts = q.attempts || 0;
      const quizPart = attempts ? q.correct / attempts : 0;
      const w = attempts >= 8 ? 0.55 : attempts >= 3 ? 0.30 : 0;
      const score = Math.round(((1 - w) * cardPart + w * quizPart) * 100);
      domScores[d.key] = {
        name: d.name, weightLabel: d.weight_label, hex: d.hex, dayRange: d.day_range,
        score, cards: cards.length, learned, attempts, correct: q.correct || 0
      };
      weighted += score * d.weight;
    }

    const due = t.cards.filter(c => { const r = reviewOf.get(c.id); return !r || new Date(r.due_at).getTime() <= now; }).length;
    const road = find(facts.road, r => r.track_id === t.id);
    const roadPct = t.total_days ? (road.done || 0) / t.total_days : 0;
    const streak = find(facts.streaks, r => r.track_id === t.id);
    const ex = find(facts.exams, r => r.track_id === t.id);

    out.tracks[t.id] = {
      code: t.code, name: t.name, hex: t.hex,
      score: Math.round(weighted * 0.8 + roadPct * 100 * 0.2),
      domains: domScores,
      roadmap: { done: road.done || 0, total: t.total_days, days: road.days || [] },
      due,
      streak: { current: streak.current || 0, best: streak.best || 0 },
      exams: { count: ex.n || 0, best: ex.best_scaled || 0 }
    };
  }
  const ids = Object.keys(out.tracks);
  out.overall = ids.length ? Math.round(ids.reduce((a, id) => a + out.tracks[id].score, 0) / ids.length) : 0;
  return out;
}

export async function readiness(pool, store, userId) {
  return computeReadiness(store, await loadFacts(pool, userId));
}
