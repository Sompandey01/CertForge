/**
 * One adapter for every provider that speaks the OpenAI "chat completions" protocol:
 * Groq, OpenRouter, Google's OpenAI-compatible Gemini endpoint, Cerebras, GitHub Models...
 * Changing provider is therefore a URL, a key and a model name, not new code.
 *
 * Same contract as the other adapters: `chat()` is an async generator of text tokens, `health()`
 * says whether the provider is usable. The API key lives only here, server-side.
 *
 * Reasoning models (such as gpt-oss) stream their "thinking" in a separate field. It is never
 * shown to the learner: only `delta.content` is yielded.
 */
import { ProviderError } from "../provider-errors.js";

const HEALTH_OK_MS = 60_000;   // do not spend a provider request on every /status poll
const HEALTH_BAD_MS = 10_000;

export function createProvider({ name, baseUrlEnv, keyEnv, modelEnv, defaultBaseUrl, defaultModel, extraBody = () => ({}) }) {
  const cfg = () => ({
    base: (process.env[baseUrlEnv] || defaultBaseUrl || "").replace(/\/+$/, ""),
    key: process.env[keyEnv] || "",
    model: process.env[modelEnv] || defaultModel || ""
  });
  let cached = null; // { until, value, fingerprint }

  const model = () => cfg().model;

  async function health() {
    const { base, key, model: m } = cfg();
    if (!base) return { ok: false, model: m, error: `${baseUrlEnv} is not set` };
    if (!key) return { ok: false, model: m, error: `${keyEnv} is not set` };
    const fingerprint = `${base}|${key}|${m}`;
    if (cached && cached.fingerprint === fingerprint && cached.until > Date.now()) return cached.value;

    let value;
    try {
      const res = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
      if (res.status === 401 || res.status === 403) value = { ok: false, model: m, error: "the API key was rejected" };
      else if (!res.ok) value = { ok: false, model: m, error: `the provider answered ${res.status}` };
      else {
        const ids = ((await res.json().catch(() => ({}))).data || []).map(x => x.id);
        value = ids.length && !ids.includes(m)
          ? { ok: false, model: m, error: `model ${m} is not available to this key` }
          : { ok: true, model: m };
      }
    } catch {
      value = { ok: false, model: m, error: "the provider could not be reached" };
    }
    cached = { fingerprint, value, until: Date.now() + (value.ok ? HEALTH_OK_MS : HEALTH_BAD_MS) };
    return value;
  }

  async function* chat({ system, messages, signal }) {
    const { base, key, model: m } = cfg();
    if (!key) throw new ProviderError(401, `${keyEnv} is not set`);
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      signal,
      body: JSON.stringify({
        model: m,
        stream: true,
        messages: [{ role: "system", content: system }, ...messages],
        // A hard ceiling. On a free tier the per-minute and per-day TOKEN budgets, shared by every
        // user, are what runs out first, and a reasoning model's thinking counts as output.
        max_completion_tokens: Number(process.env.TUTOR_MAX_OUTPUT_TOKENS || 700),
        temperature: 0.3,
        ...extraBody(m)
      })
    });
    if (!res.ok) {
      const retry = Number(res.headers.get("retry-after"));
      throw new ProviderError(res.status, (await res.text()).slice(0, 200), Number.isFinite(retry) && retry > 0 ? retry : null);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.search(/\r?\n\r?\n/)) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
        for (const line of frame.split(/\r?\n/)) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          if (payload === "[DONE]") return;
          let obj;
          try { obj = JSON.parse(payload); } catch { continue; }
          if (obj.error) throw new ProviderError(Number(obj.error.code) || 502, String(obj.error.message || "stream error").slice(0, 200));
          const delta = obj.choices?.[0]?.delta;
          if (delta && typeof delta.content === "string" && delta.content) yield delta.content; // reasoning fields are ignored on purpose
          if (obj.choices?.[0]?.finish_reason) return;
        }
      }
    }
  }

  return { name, chat, health, model };
}
