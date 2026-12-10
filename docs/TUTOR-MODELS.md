# The tutor's language model

**Default: `openai/gpt-oss-20b` on Groq's free plan.** No paid account is needed. The tutor has exactly one adapter, for any OpenAI-compatible API, with two presets (`groq` and `custom`), so changing model or provider is a setting, not a code change.

## 1. What the free plan actually gives you

From Groq's own rate-limit page (read November 2026; **check your own account's Limits page, which is authoritative**):

| `openai/gpt-oss-20b`, free plan | Limit |
|---|---|
| Requests per minute | 30 |
| Requests per day | 1,000 |
| **Tokens per minute** | **8,000** |
| **Tokens per day** | **200,000** |

Two things matter more than the headline "1,000 requests a day":

1. **Limits apply to the whole organisation, not per user.** Every learner of this app draws from the same pool.
2. **Tokens run out long before requests do.** A request carries the system prompt, the learner context and the chat history, and a *reasoning* model's hidden thinking counts as output.

(Some third-party sites quote far larger daily request numbers for this model. They do not match Groq's own documentation, so they are not used here.)

## 2. What that means for Certforge (measured, then estimated)

| Piece of one request | Size |
|---|---|
| System prompt + exam facts + learner scores (measured on all three tracks) | about 480 tokens |
| Conversation history (capped by this app at 6,000 characters) | up to about 1,500 tokens |
| The answer, including reasoning (capped at 700 tokens) | up to 700 tokens |
| **Worst case per question** | **about 2,700 tokens** |

(Tokens are estimated at 4 characters each.)

* **Per minute:** 8,000 / 2,700 is about **3 questions a minute**, in total, for everyone.
* **Per day:** 200,000 / 2,700 is about **75 questions a day** in the worst case, and roughly 150 for typical short exchanges.

**So plan on roughly 75-150 tutor questions a day across all users.** That is plenty for a personal study tool and a demo, and not enough for a public product. Before this change the history window could reach about 7,000 tokens, which alone nearly fills the 8,000-per-minute limit, so long conversations would have failed.

## 3. What the app does to live within that

| Protection | Where |
|---|---|
| History trimmed to the newest 6 messages, 1,500 characters each, 6,000 total | `services/tutor/src/history.js` |
| Answer capped at 700 tokens (`TUTOR_MAX_OUTPUT_TOKENS`) and reasoning effort set to `low` | `providers/openai-compatible.js`, `providers/groq.js` |
| **25 questions per learner per day** (`TUTOR_PER_DAY`), 10 per minute, so one person cannot use up everyone's quota | `services/tutor/src/index.js` |
| When the provider says "rate limit" (HTTP 429), the learner sees one plain sentence with a rough wait, and the event is counted in `tutor_provider_errors_total` | `provider-errors.js` |
| The model's "thinking" is never shown to learners | tested |
| `/status` checks the key and model without spending a request on every poll (cached 60 s) | `openai-compatible.js` |

All of these are overridable through environment variables (`TUTOR_MAX_TURNS`, `TUTOR_MAX_CHARS`, `TUTOR_MAX_INPUT_CHARS`, `TUTOR_PER_DAY`, ...).

## 4. Is there a better free option?

| Option | Free allowance (as reported, verify before relying on it) | Verdict |
|---|---|---|
| **Groq `openai/gpt-oss-20b`** (default) | the table above | Fast, OpenAI-compatible, no card reported. Small token budget. |
| **Groq `openai/gpt-oss-120b`** | the same free-plan limits as the 20B in Groq's table | **The easy upgrade.** Same quota, a larger and generally stronger model. Set `GROQ_MODEL` / `tutor_model`. |
| **OpenRouter `openai/gpt-oss-20b:free`** | reported as about 20 requests a minute and 50 a day, rising to about 1,000 a day after a one-time $10 credit | Same model, tighter request cap. A useful second source: `TUTOR_PROVIDER=custom`. |
| **Google Gemini API (free tier)** | Google no longer publishes a simple per-model table, third-party numbers disagree, and free-tier prompts may be used to improve Google's products | Often stronger answers and larger quotas, but unclear limits and a data-use trade-off. Reachable through `custom` if its OpenAI-compatible endpoint suits you. |
| **Cerebras** | the open free tier ended in July 2026; a small trial credit now needs a payment method | Not free any more. |
| **A local Ollama, through `custom`** | unlimited, on your own machine | Free and private, and its OpenAI-compatible `/v1` API should work with `TUTOR_PROVIDER=custom`. **Untested against a real Ollama**; it does not fit the AWS deployment. |

**My recommendation:** keep `openai/gpt-oss-20b` as the default, and try `openai/gpt-oss-120b` on the same free quota if answers feel thin. A certification tutor benefits from the larger model, and the quota cost is the same. If you ever outgrow one free pool, the adapter lets you point at a second provider without new code.

## 5. How to switch

| To | Local (`.env`) | AWS (`infra/envs/dev/dev.tfvars`) |
|---|---|---|
| Use Groq | `TUTOR_PROVIDER=groq`, `GROQ_API_KEY=gsk_...` | `tutor_provider = "groq"`, key in the `llm` secret |
| Use the 120B model | `GROQ_MODEL=openai/gpt-oss-120b` | `tutor_model = "openai/gpt-oss-120b"` |
| Use OpenRouter or another compatible API | `TUTOR_PROVIDER=custom`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | `tutor_provider = "custom"`, `tutor_base_url`, `tutor_model`; key `{"LLM_API_KEY": "..."}` in the `llm` secret |
| Use a local Ollama (untested) | `TUTOR_PROVIDER=custom`, `LLM_BASE_URL=http://host.docker.internal:11434/v1`, `LLM_API_KEY=ollama`, `LLM_MODEL=<model>` | not supported on AWS |

On AWS, after changing `tutor_provider` or `tutor_model`, apply and then trigger a deploy (containers read these at start).

## 6. Privacy: what leaves your machine

With a hosted model, **the tutor's requests go to a third party** (Groq by default). Each request contains:

* the exam name and vendor, the domain names and weights, and the learner's readiness score per domain, their weakest domain and a few counts;
* the last few chat messages, **including whatever the learner types**.

It does **not** contain a name, an email address or an account id (the account id stays between the api and the tutor). The model key stays on the server. **I have not verified Groq's data-retention or training policy**, so check it before putting anything personal into tutor questions. A local model is the only way to keep tutor conversations entirely on your own machine.

## 7. What was verified, and what was not

**Verified (in tests)**
* The adapter against a fake server that behaves like Groq: only answer text is streamed, reasoning is dropped, events split across network chunks are parsed, an error in the middle of a stream is raised, a 429 carries its `Retry-After`, an unavailable model or bad key is reported, health checks are cached, and cancelling the request cancels the upstream call.
* Reasoning options are sent only to `gpt-oss` models.
* The `custom` preset, which is how a local Ollama would be used, against a fake OpenAI-compatible server.
* A leftover `TUTOR_PROVIDER=ollama` or `anthropic` fails at startup with an instruction for what to use instead.
* The whole stack through nginx using the default provider: 15 of 15 smoke checks, including a streamed answer that arrives over time, not all at once.
* A used-up quota produces the friendly message and the metric.
* The deploy script passes only the three allow-listed key names from the secret to the tutor.

**Not verified: I could not call the real Groq API from where this was built**
* That your key works, that `openai/gpt-oss-20b` is enabled on your account, and the exact limits your account shows.
* That Groq accepts a `system` message for this model exactly as the other OpenAI-compatible providers do (it is standard for this API, but untested against Groq itself).
* The reasoning options (`reasoning_effort`, `include_reasoning`) are taken from Groq's documentation, not from a live call. If Groq rejects them, the error appears in the tutor's logs and the fix is a one-line change in `providers/groq.js`.

## 8. Sources

* Groq rate limits: https://console.groq.com/docs/rate-limits
* Groq reasoning options: https://console.groq.com/docs/reasoning
* Gemini API rate limits: https://ai.google.dev/gemini-api/docs/rate-limits
* Cerebras rate limits: https://inference-docs.cerebras.ai/support/rate-limits
* OpenRouter free model: https://openrouter.ai/openai/gpt-oss-20b:free
