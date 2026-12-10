/**
 * Decide how much of the conversation is sent upstream.
 *
 * On a free tier the per-minute token budget is small and shared by every user, so the history is
 * bounded three ways: how many turns, how long each may be, and a total character budget. The
 * newest messages are always kept; the oldest are dropped first.
 */
export function trimHistory(messages, { maxTurns, maxChars, budgetChars = Infinity }) {
  const clean = messages
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-maxTurns)
    .map(m => ({ role: m.role, content: m.content.slice(0, maxChars) }));

  let total = clean.reduce((n, m) => n + m.content.length, 0);
  while (clean.length > 1 && total > budgetChars) total -= clean.shift().content.length;
  if (clean.length === 1 && clean[0].content.length > budgetChars) clean[0] = { ...clean[0], content: clean[0].content.slice(0, budgetChars) };
  return clean;
}
