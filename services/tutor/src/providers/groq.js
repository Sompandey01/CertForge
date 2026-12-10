/**
 * Groq: fast hosted inference of open-weight models, with a free plan that needs no card.
 *
 *   GROQ_API_KEY   from console.groq.com -> API Keys
 *   GROQ_MODEL     default openai/gpt-oss-20b (openai/gpt-oss-120b has the same free-plan quota and is stronger)
 *   GROQ_BASE_URL  override only for tests
 *
 * Free-plan limits are per ORGANISATION, so they are shared by every user of this app. See docs/TUTOR-MODELS.md.
 */
import { createProvider } from "./openai-compatible.js";

const provider = createProvider({
  name: "groq",
  baseUrlEnv: "GROQ_BASE_URL",
  keyEnv: "GROQ_API_KEY",
  modelEnv: "GROQ_MODEL",
  defaultBaseUrl: "https://api.groq.com/openai/v1",
  defaultModel: "openai/gpt-oss-20b",
  // gpt-oss models accept these; sending them to other models can be rejected, so they are conditional.
  extraBody: model => /gpt-oss/.test(model)
    ? { reasoning_effort: process.env.GROQ_REASONING_EFFORT || "low", include_reasoning: false }
    : {}
});

export const { chat, health, model } = provider;
