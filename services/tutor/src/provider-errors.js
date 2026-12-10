/**
 * What a language-model provider can go wrong with, in a shape the tutor can explain to a learner.
 * Providers throw ProviderError; index.js turns it into one human sentence (explain()).
 */
export class ProviderError extends Error {
  constructor(status, message, retryAfterSeconds = null) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** One sentence for the learner. Never includes the provider's raw message (it may contain internals). */
export function explain(err, provider) {
  if (err?.name === "AbortError") return "That took too long and was cancelled. Try a shorter question.";
  if (err instanceof ProviderError) {
    if (err.status === 429) {
      const s = err.retryAfterSeconds;
      const when = s && s <= 3600 ? `in about ${Math.max(1, Math.ceil(s / 60))} minute(s)` : "later today";
      return `The free AI quota is used up for now. It resets gradually; please try again ${when}. Your progress is unaffected.`;
    }
    if (err.status === 413) return "That conversation is too long for the free model. Start a new chat and ask again.";
    if (err.status === 401 || err.status === 403) return "The AI provider rejected this server's API key. The site owner needs to check it.";
  }
  return `The ${provider} model could not be reached. Your progress is unaffected.`;
}
