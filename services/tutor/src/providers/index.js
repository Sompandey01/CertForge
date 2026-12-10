/**
 * The model providers the tutor can use. Both are the same OpenAI-compatible adapter with different
 * defaults, so adding another provider is almost always a setting, not code.
 *
 *   groq    Groq's free tier (the default)             GROQ_API_KEY, GROQ_MODEL
 *   custom  any OpenAI-compatible API                  LLM_BASE_URL, LLM_API_KEY, LLM_MODEL
 */
import * as groq from "./groq.js";
import * as custom from "./custom.js";

const PROVIDERS = { groq, custom };
export const PROVIDER_NAMES = Object.keys(PROVIDERS);

// Providers without a dedicated adapter get a clear instruction instead of a bare failure.
const REMOVED = {
  ollama: "Ollama has no dedicated provider. To use a local Ollama, set TUTOR_PROVIDER=custom, " +
    "LLM_BASE_URL=http://host.docker.internal:11434/v1, LLM_API_KEY=ollama (any value) and LLM_MODEL=<your model>.",
  anthropic: "Anthropic has no dedicated provider. Use TUTOR_PROVIDER=custom with any OpenAI-compatible API."
};

export function resolveProvider(name) {
  const provider = PROVIDERS[name];
  if (provider) return provider;
  throw new Error(`TUTOR_PROVIDER must be one of ${PROVIDER_NAMES.join(", ")}; got "${name}". ${REMOVED[name] || ""}`.trim());
}
