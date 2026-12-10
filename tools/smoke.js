/**
 * End-to-end API journey. Used by CI against the Compose stack and, later, by
 * every deploy workflow against EC2 / ECS / EKS (BASE_URL = the load balancer).
 *
 *   node tools/smoke.js http://localhost:8000
 */
const base = (process.argv[2] || process.env.BASE_URL || "http://localhost:8000").replace(/\/$/, "");
let token = "", step = 0;

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}
async function check(name, fn) {
  step++;
  try { await fn(); console.log(`  ✓ ${String(step).padStart(2)} ${name}`); }
  catch (e) { console.error(`  ✗ ${String(step).padStart(2)} ${name}\n      ${e.message}`); process.exit(1); }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

console.log(`smoke test → ${base}`);
let track, cards, exam;

await check("web serves the app shell with a CSP", async () => {
  const r = await fetch(base + "/");
  must(r.status === 200, `GET / → ${r.status}`);
  must((r.headers.get("content-security-policy") || "").includes("script-src 'self'"), "missing CSP");
});
await check("/readyz reports ready (edge -> api -> database)", async () => {
  const r = await fetch(base + "/readyz");
  const j = await r.json().catch(() => ({}));
  must(r.status === 200 && j.ok === true, `GET /readyz → ${r.status} ${JSON.stringify(j)}`);
});
await check("unauthenticated API call is refused", async () => {
  const r = await call("GET", "/api/content/tracks");
  must(r.status === 401, `expected 401, got ${r.status}`);
});
await check("guest session is issued", async () => {
  const r = await call("POST", "/api/auth/guest");
  must(r.status === 200 && r.json?.token, `status ${r.status}`);
  token = r.json.token;
});
await check("catalogue lists tracks (database seeded)", async () => {
  const r = await call("GET", "/api/content/tracks");
  must(r.status === 200 && r.json.tracks?.length >= 3, `tracks: ${r.json?.tracks?.length}`);
  track = r.json.tracks[0].id;
});
await check("due queue returns cards (progress reads content)", async () => {
  const r = await call("GET", `/api/progress/due/${track}?limit=3`);
  must(r.status === 200 && r.json.cards?.length > 0, `status ${r.status}`);
  cards = r.json.cards;
});
await check("rating a card persists a review", async () => {
  const r = await call("POST", "/api/progress/reviews", { cardId: cards[0].id, trackId: track, grade: 3 });
  must(r.status === 200 && r.json.box >= 1, `status ${r.status} ${r.text.slice(0, 120)}`);
});
await check("the reviewed card is no longer due", async () => {
  const r = await call("GET", `/api/progress/due/${track}?limit=200`);
  must(!r.json.cards.some(c => c.id === cards[0].id), "card still due");
});
await check("exam is served with answers withheld", async () => {
  const r = await call("POST", `/api/content/tracks/${track}/exam`, { count: 5 });
  must(r.status === 200 && r.json.questions?.length > 0, `status ${r.status}`);
  must(!r.text.includes('"answers"'), "answers leaked to the client");
  exam = r.json.questions;
});
await check("grading happens server-side", async () => {
  const r = await call("POST", `/api/content/tracks/${track}/grade`, { answers: exam.map(q => ({ questionId: q.id, chosen: [0] })) });
  must(r.status === 200 && typeof r.json.total === "number" && r.json.total === exam.length, `status ${r.status}`);
});
await check("progress summary reflects the work", async () => {
  const r = await call("GET", "/api/progress/summary");
  must(r.status === 200, `status ${r.status}`);
});
await check("signing up from the guest session keeps the progress", async () => {
  const email = `smoke${Date.now()}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: "smoke test password", guestToken: token });
  must(r.status === 200 && r.json?.token, `register → ${r.status} ${r.text.slice(0, 100)}`);
  token = r.json.token;
  const due = await call("GET", `/api/progress/due/${track}?limit=200`);
  must(!due.json.cards.some(c => c.id === cards[0].id), "the review did not survive the upgrade");
  const login = await call("POST", "/api/auth/login", { email, password: "smoke test password" });
  must(login.status === 200 && login.json?.token, `login → ${login.status}`);
});
await check("tutor status endpoint answers", async () => {
  const r = await call("GET", "/api/tutor/status");
  must(r.status === 200, `status ${r.status}`);
});
// Only when a fake or real model is behind the tutor and the caller opts in: it costs tokens on a real model.
if (process.env.SMOKE_TUTOR_STREAM === "1") {
  await check("tutor answer streams through every hop (not buffered)", async () => {
    const res = await fetch(base + "/api/tutor/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ trackId: track, messages: [{ role: "user", content: "what is a pod?" }] }),
      signal: AbortSignal.timeout(30000)
    });
    must(res.status === 200, `chat → ${res.status}`);
    must(/text\/event-stream/.test(res.headers.get("content-type") || ""), "not an event stream");
    const reader = res.body.getReader();
    const stamps = []; let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      stamps.push(Date.now()); text += Buffer.from(value).toString();
    }
    must(/event: done/.test(text), "the stream never finished with a done event");
    must(stamps.length >= 3 && stamps.at(-1) - stamps[0] >= 500,
      `arrived as ${stamps.length} chunk(s) over ${stamps.at(-1) - stamps[0]} ms: something is buffering`);
  });
}
await check("/metrics is NOT reachable through the public edge", async () => {
  const r = await fetch(base + "/metrics");
  const t = await r.text();
  must(!t.includes("http_requests_total"), "metrics exposed publicly");
});
console.log(`\nall ${step} checks passed`);
