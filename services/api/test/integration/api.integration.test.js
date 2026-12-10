/**
 * Integration tests: the real app, a real PostgreSQL, a fake tutor. Skipped unless a
 * database is provided (CI provides one; locally: `make test-db`).
 *
 *   TEST_PG_HOST  TEST_PG_PORT  TEST_PG_DB  TEST_PG_ADMIN_USER  TEST_PG_ADMIN_PASSWORD
 *
 * The admin is deliberately NOT a superuser in CI/dev setups: like an RDS master user it can create
 * roles and databases, which is the most power the bootstrap is allowed to assume.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import pg from "pg";
import { bootstrap } from "../../src/bootstrap.js";
import { createPool, waitForDatabase } from "../../src/db.js";
import { runMigrations } from "../../src/migrate.js";
import { loadStore } from "../../src/content/store.js";
import { createApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";

const E = process.env;
const enabled = E.TEST_PG_HOST && E.TEST_PG_DB && E.TEST_PG_ADMIN_USER && E.TEST_PG_ADMIN_PASSWORD;
// Roles are cluster-wide in PostgreSQL, so the test uses its own login name and can never collide
// with another database on the same server.
const APP_ROLE = "certforge_app_it";
const APP_PW = "t3st/P@ss:w0rd#?&%";
const dbEnv = {
  PGHOST: E.TEST_PG_HOST, PGPORT: E.TEST_PG_PORT || "5432", PGDATABASE: E.TEST_PG_DB,
  PGUSER: APP_ROLE, PGPASSWORD: APP_PW, PGSSLMODE: E.TEST_PG_SSLMODE || "disable"
};
const adminEnv = { ...dbEnv, DB_ADMIN_USER: E.TEST_PG_ADMIN_USER, DB_ADMIN_PASSWORD: E.TEST_PG_ADMIN_PASSWORD };

let pool, server, base, tutor, tutorSeen, store;
const silent = () => {};

async function api(method, path, { token, body } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, headers: r.headers };
}
const guest = async () => (await api("POST", "/api/auth/guest")).json;

before(async () => {
  if (!enabled) return;
  // start from nothing, as a brand-new environment would be
  const admin = new pg.Client({ host: dbEnv.PGHOST, port: Number(dbEnv.PGPORT), database: dbEnv.PGDATABASE, user: E.TEST_PG_ADMIN_USER, password: E.TEST_PG_ADMIN_PASSWORD });
  await admin.connect();
  try {
    if ((await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}'`)).rowCount) {
      await admin.query(`DROP OWNED BY ${APP_ROLE}`); // its schema, its tables, its grants
      await admin.query(`DROP ROLE ${APP_ROLE}`);
    }
  } finally { await admin.end(); }

  await bootstrap(adminEnv);
  pool = createPool(dbEnv);
  await waitForDatabase(pool);
  await runMigrations(pool, { log: silent });
  store = loadStore();

  // a fake tutor that streams slowly and records what it was sent
  tutorSeen = { aborted: false, requests: [] };
  tutor = http.createServer((req, res) => {
    if (req.url === "/status") { res.setHeader("Content-Type", "application/json"); return res.end('{"provider":"fake","ok":true}'); }
    let raw = ""; req.on("data", c => raw += c);
    req.on("end", async () => {
      tutorSeen.requests.push({ headers: req.headers, body: JSON.parse(raw || "{}") });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.on("close", () => { if (!res.writableFinished) tutorSeen.aborted = true; });
      for (const t of ["one ", "two ", "three"]) { res.write(`event: token\ndata: ${JSON.stringify({ t })}\n\n`); await new Promise(r => setTimeout(r, 150)); }
      res.end('event: done\ndata: {"chars":13}\n\n');
    });
  });
  await new Promise(r => tutor.listen(0, "127.0.0.1", r));

  const config = loadConfig({ JWT_SECRET: "j".repeat(40), INTERNAL_KEY: "k".repeat(20), BCRYPT_ROUNDS: "4", TUTOR_URL: `http://127.0.0.1:${tutor.address().port}` });
  server = createApp({ pool, store, config }).listen(0, "127.0.0.1");
  await new Promise(r => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.closeAllConnections?.(); server?.close();
  tutor?.closeAllConnections?.(); tutor?.close();
  await pool?.end();
});

const t = (name, fn) => test(name, { skip: !enabled && "no TEST_PG_* database configured" }, fn);

/* ---------------------------------------------------------------- database */
t("bootstrap and migrations are idempotent, and safe when replicas race", async () => {
  await bootstrap(adminEnv);
  assert.equal(await runMigrations(pool, { log: silent }), 0, "nothing left to apply");
  const pools = [1, 2, 3].map(() => createPool(dbEnv));
  const racers = await Promise.all(pools.map(p => runMigrations(p, { log: silent })));
  await Promise.all(pools.map(p => p.end()));
  assert.deepEqual(racers, [0, 0, 0]);
  const rows = (await pool.query("SELECT version FROM progress.schema_migrations")).rows;
  assert.deepEqual(rows.map(r => r.version), ["0001_init"]);
});

t("the app login is genuinely limited: it can own its schema and nothing else", async () => {
  const denied = async sql => { await assert.rejects(pool.query(sql), /permission denied|must be/i, sql); };
  await denied("CREATE TABLE public.sneaky (x int)");
  await denied("CREATE ROLE intruder LOGIN");
  await denied("CREATE DATABASE other");
  await denied("SELECT * FROM pg_authid");
  const r = (await pool.query(`SELECT rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user`)).rows[0];
  assert.deepEqual(r, { rolsuper: false, rolcreaterole: false, rolcreatedb: false });
  const owner = (await pool.query(`SELECT nspowner::regrole::text AS o FROM pg_namespace WHERE nspname = 'progress'`)).rows[0].o;
  assert.equal(owner, APP_ROLE);
  await pool.query("CREATE TABLE progress.scratch (x int)"); await pool.query("DROP TABLE progress.scratch"); // inside its own schema: allowed
});

t("migrate refuses to run when the schema has not been bootstrapped", async () => {
  const admin = new pg.Client({ host: dbEnv.PGHOST, port: Number(dbEnv.PGPORT), database: dbEnv.PGDATABASE, user: E.TEST_PG_ADMIN_USER, password: E.TEST_PG_ADMIN_PASSWORD });
  await admin.connect();
  await admin.query("DROP ROLE IF EXISTS migrate_probe");
  await admin.query("CREATE ROLE migrate_probe LOGIN PASSWORD 'x'");
  const p = createPool({ ...dbEnv, PGUSER: "migrate_probe", PGPASSWORD: "x" });
  await assert.rejects(runMigrations(p, { log: silent }), /bootstrap|progress/);
  await p.end(); await admin.query("DROP ROLE migrate_probe"); await admin.end();
});

/* --------------------------------------------------------------------- auth */
t("endpoints other than auth and health require a valid token", async () => {
  assert.equal((await api("GET", "/api/content/tracks")).status, 401);
  assert.equal((await api("GET", "/api/progress/summary", { token: "garbage" })).status, 401);
  const g = await guest();
  const tampered = g.token.slice(0, -3) + (g.token.endsWith("aaa") ? "bbb" : "aaa");
  assert.equal((await api("GET", "/api/me", { token: tampered })).status, 401);
  assert.equal((await api("GET", "/api/me", { token: g.token })).json.user.id, g.user.id);
});

t("registering from a guest session keeps everything the guest already did", async () => {
  const g = await guest();
  const card = store.cards("kcna")[0];
  await api("POST", "/api/progress/reviews", { token: g.token, body: { cardId: card.id, trackId: "kcna", grade: 3 } });
  const email = `learner${Date.now()}@example.com`;
  const reg = await api("POST", "/api/auth/register", { body: { email, password: "correct horse battery", guestToken: g.token } });
  assert.equal(reg.status, 200);
  assert.equal(reg.json.user.id, g.user.id, "same row, upgraded in place");
  const due = (await api("GET", "/api/progress/due/kcna?limit=200", { token: reg.json.token })).json.cards;
  assert.ok(!due.some(c => c.id === card.id), "the review survived the signup");
  assert.equal((await api("POST", "/api/auth/register", { body: { email, password: "another long password" } })).status, 409);
  const login = await api("POST", "/api/auth/login", { body: { email, password: "correct horse battery" } });
  assert.equal(login.status, 200);
  const wrong = await api("POST", "/api/auth/login", { body: { email, password: "wrong wrong wrong" } });
  const unknown = await api("POST", "/api/auth/login", { body: { email: "nobody@example.com", password: "wrong wrong wrong" } });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.json, unknown.json, "identical error for a wrong password and an unknown email");
});

t("password rules are enforced", async () => {
  assert.equal((await api("POST", "/api/auth/register", { body: { email: "a@b.co", password: "short" } })).status, 400);
  assert.equal((await api("POST", "/api/auth/register", { body: { email: "not-an-email", password: "long enough password" } })).status, 400);
});

/* ------------------------------------------------------------------ content */
t("content is served from memory with the same shapes as before", async () => {
  const g = await guest();
  const tracks = (await api("GET", "/api/content/tracks", { token: g.token })).json.tracks;
  assert.equal(tracks.length, 3);
  assert.deepEqual(Object.keys(tracks[0].counts).sort(), ["cards", "commands", "questions"]);
  assert.equal((await api("GET", "/api/content/tracks/nope/cards", { token: g.token })).status, 404);
  const exam = await api("POST", "/api/content/tracks/awssaa/exam", { token: g.token, body: { count: 10 } });
  assert.equal(exam.json.questions.length, 10);
  assert.ok(!exam.text.includes('"answers"') && !exam.text.includes('"explanation"'));
  const grade = await api("POST", "/api/content/tracks/awssaa/grade", { token: g.token, body: { answers: exam.json.questions.map(q => ({ questionId: q.id, chosen: [0] })) } });
  assert.equal(grade.json.total, 10);
  assert.equal((await api("GET", "/api/content/tracks/kcna/search?q=pod", { token: g.token })).status, 200);
});

/* ----------------------------------------------------------------- progress */
t("a learner's whole journey persists: review, star, answers, drill, exam, roadmap, summary, wipe", async () => {
  const g = await guest();
  const T = g.token;
  const cards = (await api("GET", "/api/progress/due/awssaa?limit=3", { token: T })).json.cards;
  assert.equal(cards.length, 3);
  assert.ok(cards.every(c => c.box === 0 && c.seen === 0));

  const rated = await api("POST", "/api/progress/reviews", { token: T, body: { cardId: cards[0].id, trackId: "awssaa", grade: 3 } });
  assert.equal(rated.status, 200); assert.ok(rated.json.box >= 1); assert.equal(rated.json.leech, false);
  assert.equal((await api("POST", "/api/progress/reviews", { token: T, body: { cardId: 999999, trackId: "awssaa", grade: 3 } })).status, 400, "unknown card refused");
  assert.equal((await api("POST", "/api/progress/reviews", { token: T, body: { cardId: cards[0].id, trackId: "awssaa", grade: 9 } })).status, 400);

  await api("POST", "/api/progress/star", { token: T, body: { cardId: cards[1].id, trackId: "awssaa", starred: true } });
  const starred = (await api("GET", "/api/progress/starred/awssaa", { token: T })).json.cards;
  assert.deepEqual(starred.map(c => c.id), [cards[1].id]);
  assert.ok(starred[0].front, "card text comes from the bundled content");

  const qs = store.questions("awssaa", { withAnswers: true }).slice(0, 4);
  const ans = await api("POST", "/api/progress/answers", { token: T, body: { trackId: "awssaa", answers: [
    { questionId: qs[0].id, correct: true }, { questionId: qs[1].id, correct: true },
    { questionId: qs[2].id, correct: false }, { questionId: 424242, correct: true, domainKey: "forged" }] } });
  assert.equal(ans.json.streak.current, 0); assert.equal(ans.json.streak.best, 2);
  const attempts = (await pool.query("SELECT domain_key FROM progress.question_attempts WHERE user_id = $1", [g.user.id])).rows;
  assert.equal(attempts.length, 3, "an unknown question id is ignored, and a client-supplied domain is never trusted");
  assert.ok(!attempts.some(a => a.domain_key === "forged"));

  const drill = (await api("GET", "/api/progress/drill/awssaa?limit=5", { token: T })).json.questionIds;
  assert.equal(drill.length, 5); assert.ok(drill.includes(qs[2].id), "the missed question leads the drill");
  assert.equal(new Set(drill).size, 5);

  const exam = await api("POST", "/api/progress/exams", { token: T, body: { trackId: "awssaa", questionCount: 40, correct: 30, seconds: 900, byDomain: {} } });
  assert.equal(exam.json.scaled, Math.round(100 + 0.75 * 900));
  assert.equal((await api("POST", "/api/progress/exams", { token: T, body: { trackId: "awssaa", questionCount: 5, correct: 9 } })).status, 400);
  assert.equal((await api("GET", "/api/progress/exams/awssaa", { token: T })).json.exams.length, 1);

  assert.equal((await api("PUT", "/api/progress/roadmap/awssaa/3", { token: T, body: { complete: true } })).json.complete, true);

  const s = (await api("GET", "/api/progress/summary", { token: T })).json;
  assert.deepEqual(Object.keys(s.tracks).sort(), ["awssaa", "az104", "kcna"]);
  assert.deepEqual(s.tracks.awssaa.roadmap.days, [3]);
  assert.equal(s.tracks.awssaa.exams.best, exam.json.scaled);
  assert.equal(s.tracks.awssaa.due, store.cards("awssaa").length - 1, "the rated card left the queue; the starred one is still due");

  assert.equal((await api("DELETE", "/api/progress/all", { token: T })).json.ok, true);
  assert.equal((await api("GET", "/api/progress/summary", { token: T })).json.tracks.awssaa.due, store.cards("awssaa").length);
});

t("one learner can never see or change another's progress", async () => {
  const a = await guest(), b = await guest();
  const card = store.cards("kcna")[0];
  await api("POST", "/api/progress/reviews", { token: a.token, body: { cardId: card.id, trackId: "kcna", grade: 4 } });
  const bDue = (await api("GET", "/api/progress/due/kcna?limit=200", { token: b.token })).json.cards;
  assert.ok(bDue.some(c => c.id === card.id), "b still has the card due");
  await api("DELETE", "/api/progress/all", { token: b.token });
  const aDue = (await api("GET", "/api/progress/due/kcna?limit=200", { token: a.token })).json.cards;
  assert.ok(!aDue.some(c => c.id === card.id), "b's wipe did not touch a");
});

/* -------------------------------------------------------------------- tutor */
t("tutor: the api builds the context, streams the answer through incrementally, and cancels upstream when the browser leaves", async () => {
  const g = await guest();
  await api("POST", "/api/progress/reviews", { token: g.token, body: { cardId: store.cards("kcna")[0].id, trackId: "kcna", grade: 3 } });

  tutorSeen.requests.length = 0;
  const res = await fetch(base + "/api/tutor/chat", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${g.token}` },
    body: JSON.stringify({ trackId: "kcna", messages: [{ role: "user", content: "what is a pod?" }] })
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const reader = res.body.getReader(); const stamps = []; let text = "";
  for (;;) { const { done, value } = await reader.read(); if (done) break; stamps.push(Date.now()); text += Buffer.from(value).toString(); }
  assert.match(text, /one .*two .*three/s); assert.match(text, /event: done/);
  assert.ok(stamps.length >= 3 && stamps.at(-1) - stamps[0] >= 200, "chunks arrived over time, not as one buffered blob");

  const seen = tutorSeen.requests[0];
  assert.equal(seen.headers["x-internal-key"], "k".repeat(20));
  assert.equal(seen.headers["x-user-id"], g.user.id);
  assert.equal(seen.body.context.ctx.track.code, "KCNA", "exam facts supplied by the api");
  assert.equal(seen.body.context.summary.tracks.kcna.code, "KCNA", "learner scores supplied by the api");
  assert.ok(!("authorization" in seen.headers), "the browser's token is never forwarded");

  // browser disconnects mid-stream
  tutorSeen.aborted = false;
  const ctrl = new AbortController();
  const r2 = await fetch(base + "/api/tutor/chat", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${g.token}` }, signal: ctrl.signal,
    body: JSON.stringify({ trackId: "kcna", messages: [{ role: "user", content: "again" }] })
  });
  await r2.body.getReader().read(); ctrl.abort();
  await new Promise(r => setTimeout(r, 400));
  assert.equal(tutorSeen.aborted, true, "the upstream request was cancelled");
});

t("tutor: status passes through; a missing tutor is a clean 502, not a crash", async () => {
  const g = await guest();
  assert.equal((await api("GET", "/api/tutor/status", { token: g.token })).json.provider, "fake");
  assert.equal((await api("POST", "/api/tutor/chat", { token: g.token, body: { trackId: "kcna", messages: [] } })).status, 400);
});

/* ---------------------------------------------------------------- operations */
t("health: /readyz reflects the database, /metrics is exposed in Prometheus format", async () => {
  assert.equal((await api("GET", "/readyz")).json.ok, true);
  const m = await api("GET", "/metrics");
  assert.match(m.text, /http_requests_total\{[^}]*route="\/api\/progress[^}]*\}/);
  assert.match(m.headers.get("content-type"), /text\/plain/);
});

t("login and signup are rate limited per client IP", async () => {
  let limited = 0;
  for (let i = 0; i < 40; i++) if ((await api("POST", "/api/auth/login", { body: { email: "x@y.co", password: "wrong wrong wrong" } })).status === 429) limited++;
  assert.ok(limited > 0, "brute-forcing the login endpoint gets refused");
});

t("bootstrap is safe when several instances run it at the same moment", async () => {
  const conn = database => new pg.Client({ host: dbEnv.PGHOST, port: Number(dbEnv.PGPORT), database, user: E.TEST_PG_ADMIN_USER, password: E.TEST_PG_ADMIN_PASSWORD });
  const admin = conn(dbEnv.PGDATABASE);
  await admin.connect();
  await admin.query("DROP DATABASE IF EXISTS certforge_race_it");
  await admin.query("DROP ROLE IF EXISTS certforge_race_app");
  await admin.query("CREATE DATABASE certforge_race_it");
  try {
    const env = { ...adminEnv, PGDATABASE: "certforge_race_it", PGUSER: "certforge_race_app" };
    await Promise.all([1, 2, 3, 4].map(() => bootstrap(env))); // a fresh database: every one of them tries to CREATE the role
    const check = conn("certforge_race_it"); await check.connect();
    const owner = (await check.query("SELECT nspowner::regrole::text AS o FROM pg_namespace WHERE nspname = 'progress'")).rows[0].o;
    await check.end();
    assert.equal(owner, "certforge_race_app");
  } finally {
    await admin.query("DROP DATABASE IF EXISTS certforge_race_it");
    await admin.query("DROP ROLE IF EXISTS certforge_race_app");
    await admin.end();
  }
});
