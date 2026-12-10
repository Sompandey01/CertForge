/**
 * Search over the bundled content, in memory. 629 items, so a linear scan is
 * microseconds and an index would be ceremony.
 *
 *  - cards / questions: every query term must appear (AND), after lower-casing,
 *    dropping stop words and light stemming ("subnets" finds "subnet"). Ranked by
 *    how often terms occur, with the card FRONT counting double.
 *  - commands: substring match on command or tag, ordered by trigram similarity,
 *    so `kubectl get po` surfaces `kubectl get pods`.
 *
 * Behaviour is close to, but not identical with, the PostgreSQL full-text and
 * pg_trgm search it replaces (no phrase or negation syntax, simpler stemming).
 */
const STOP = new Set(["a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "is", "are", "with", "by", "at", "as", "it", "be", "this", "that", "what", "which"]);

export function stem(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 5 && w.endsWith("sses")) return w.slice(0, -2);
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export function tokenize(text) {
  return String(text).toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !STOP.has(w)).map(stem);
}

function termCounts(text, weight, into) {
  for (const t of tokenize(text)) into.set(t, (into.get(t) || 0) + weight);
}

/** Build once at startup: id -> Map(term -> weight). */
export function buildIndex(items, fields) {
  return items.map(item => {
    const terms = new Map();
    for (const [field, weight] of fields) termCounts(item[field], weight, terms);
    return { item, terms };
  });
}

export function searchIndex(index, query, limit) {
  const q = [...new Set(tokenize(query))];
  if (!q.length) return [];
  const hits = [];
  for (const { item, terms } of index) {
    let rank = 0, all = true;
    for (const t of q) {
      const w = terms.get(t);
      if (!w) { all = false; break; }
      rank += w;
    }
    if (all) hits.push({ item, rank });
  }
  hits.sort((a, b) => b.rank - a.rank || a.item.id - b.item.id);
  return hits.slice(0, limit);
}

/** pg_trgm-style similarity: |shared trigrams| / |all trigrams|, words padded with two leading and one trailing space. */
export function trigrams(s) {
  const out = new Set();
  for (const word of String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    const p = `  ${word} `;
    for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  }
  return out;
}

export function similarity(a, b) {
  const A = trigrams(a), B = trigrams(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const g of A) if (B.has(g)) shared++;
  return shared / (A.size + B.size - shared);
}

export function searchCommands(commands, query, limit) {
  const needle = String(query).toLowerCase();
  return commands
    .filter(c => c.command.toLowerCase().includes(needle) || c.tag.toLowerCase().includes(needle))
    .map(c => ({ ...c, sim: similarity(c.command, query) }))
    .sort((a, b) => b.sim - a.sim || a.id - b.id)
    .slice(0, limit);
}
