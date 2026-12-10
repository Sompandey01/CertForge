/**
 * Any other OpenAI-compatible provider, configured entirely by environment variables:
 *
 *   LLM_BASE_URL   e.g. https://openrouter.ai/api/v1
 *   LLM_API_KEY    the provider's key
 *   LLM_MODEL      e.g. openai/gpt-oss-20b:free
 *
 * Use it to try OpenRouter, Google's Gemini OpenAI-compatible endpoint, etc. without new code.
 */
import { createProvider } from "./openai-compatible.js";

const provider = createProvider({
  name: "custom",
  baseUrlEnv: "LLM_BASE_URL",
  keyEnv: "LLM_API_KEY",
  modelEnv: "LLM_MODEL",
  defaultBaseUrl: "",
  defaultModel: ""
});

export const { chat, health, model } = provider;
