/**
 * The single place the browser talks to the network.
 *
 * Everything goes to /api on the same origin — nginx proxies that to the
 * gateway — so there is no CORS preflight, no cross-origin credential
 * handling, and no third-party host in the CSP's connect-src.
 *
 * The token lives in memory plus sessionStorage. Not localStorage: a token in
 * sessionStorage dies with the tab, which is the right default for a shared
 * or public machine.
 */
const TOKEN_KEY = "certforge.token";

let token = null;
try { token = sessionStorage.getItem(TOKEN_KEY); } catch { /* private mode */ }

export function setToken(t) {
  token = t;
  try { t ? sessionStorage.setItem(TOKEN_KEY, t) : sessionStorage.removeItem(TOKEN_KEY); } catch {}
}
export const getToken = () => token;

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `request failed (${status})`);
    this.status = status;
    this.body = body;
  }
}

async function request(path, { method = "GET", body, timeout = 20000, retry = 1 } = {}) {
  const ctrl = new AbortController();
  const kill = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch("/api" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal
    });
    clearTimeout(kill);

    if (res.status === 401) { setToken(null); throw new ApiError(401, { error: "session expired" }); }
    const text = await res.text();
    const parsed = text ? JSON.parse(text) : {};
    if (!res.ok) throw new ApiError(res.status, parsed);
    return parsed;
  } catch (e) {
    clearTimeout(kill);
    // One retry, and only for transient conditions. A 4xx is never retried,
    // because repeating a rejected request just burns the rate limit.
    const transient = e.name === "AbortError" || e instanceof TypeError ||
                      (e instanceof ApiError && e.status >= 500);
    if (retry > 0 && transient) {
      await new Promise(r => setTimeout(r, 400));
      return request(path, { method, body, timeout, retry: retry - 1 });
    }
    throw e;
  }
}

export const api = {
  /* ---- auth ---- */
  guest:    ()            => request("/auth/guest", { method: "POST", body: {} }),
  register: payload       => request("/auth/register", { method: "POST", body: payload }),
  login:    payload       => request("/auth/login", { method: "POST", body: payload }),
  me:       ()            => request("/me"),

  /* ---- content ---- */
  tracks:    ()                     => request("/content/tracks"),
  cards:     (t, domain)            => request(`/content/tracks/${t}/cards${domain ? "?domain=" + encodeURIComponent(domain) : ""}`),
  questions: (t, opts = {})         => {
    const p = new URLSearchParams();
    if (opts.domain) p.set("domain", opts.domain);
    if (opts.ids) p.set("ids", opts.ids.join(","));
    if (opts.answers) p.set("answers", "1");
    return request(`/content/tracks/${t}/questions?` + p.toString());
  },
  examSet:  (t, count)              => request(`/content/tracks/${t}/exam`, { method: "POST", body: { count } }),
  grade:    (t, answers)            => request(`/content/tracks/${t}/grade`, { method: "POST", body: { answers } }),
  roadmap:  t                       => request(`/content/tracks/${t}/roadmap`),
  commands: t                       => request(`/content/tracks/${t}/commands`),
  search:   (t, q)                  => request(`/content/tracks/${t}/search?q=` + encodeURIComponent(q)),

  /* ---- progress ---- */
  summary:  ()                      => request("/progress/summary"),
  due:      (t, domain, limit = 40) => request(`/progress/due/${t}?limit=${limit}${domain ? "&domain=" + encodeURIComponent(domain) : ""}`),
  starred:  t                       => request(`/progress/starred/${t}`),
  review:   payload                 => request("/progress/reviews", { method: "POST", body: payload }),
  star:     payload                 => request("/progress/star", { method: "POST", body: payload }),
  answers:  payload                 => request("/progress/answers", { method: "POST", body: payload }),
  drill:    (t, limit = 12)         => request(`/progress/drill/${t}?limit=${limit}`),
  saveExam: payload                 => request("/progress/exams", { method: "POST", body: payload }),
  exams:    t                       => request(`/progress/exams/${t}`),
  markDay:  (t, day, complete)      => request(`/progress/roadmap/${t}/${day}`, { method: "PUT", body: { complete } }),
  wipe:     ()                      => request("/progress/all", { method: "DELETE" }),

  /* ---- tutor ---- */
  tutorStatus: () => request("/tutor/status", { timeout: 6000, retry: 0 })
};

/**
 * Streaming tutor call.
 *
 * fetch + a manual SSE parser rather than EventSource, because EventSource
 * cannot send a POST body or an Authorization header. Frames are separated by
 * a blank line; a partial frame is kept in the buffer until the rest arrives.
 *
 * Returns an abort function so a view can cancel an in-flight answer.
 */
export function streamTutor({ trackId, messages, onMeta, onToken, onDone, onError }) {
  const ctrl = new AbortController();

  (async () => {
    try {
      const res = await fetch("/api/tutor/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ trackId, messages }),
        signal: ctrl.signal
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        onError(body.error || `tutor responded ${res.status}`);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) !== -1) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let event = "message", data = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (!data) continue;
          let payload;
          try { payload = JSON.parse(data); } catch { continue; }
          if (event === "meta") onMeta?.(payload);
          else if (event === "token") onToken(payload.t);
          else if (event === "error") onError(payload.message);
          else if (event === "done") onDone(payload);
        }
      }
      onDone({});
    } catch (e) {
      if (e.name !== "AbortError") onError("The tutor connection dropped. Your progress is unaffected.");
    }
  })();

  return () => ctrl.abort();
}
