/**
 * Embedded migrations: the api brings its own schema up to date at startup.
 *
 * It runs as the APP role, which owns the single "progress" schema and nothing
 * else, so a bug here can only ever damage this application's own tables.
 * (Creating that role and schema is the one thing the app cannot do for itself;
 * see bootstrap.js.)
 *
 *   - NNNN_name.sql files run once, in numeric order, each in a transaction.
 *   - Each applied file's checksum is recorded; editing an applied file is an error.
 *   - A Postgres advisory lock serialises replicas, so three tasks starting
 *     together cannot race each other into "relation already exists".
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const LOCK_KEY = 727275; // arbitrary, fixed, distinct from anything else in the database
const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export const sha256 = text => createHash("sha256").update(text).digest("hex");

export function discover(dir) {
  return fs.readdirSync(dir)
    .map(f => ({ f, m: FILE.exec(f) }))
    .filter(x => x.m)
    .map(({ f, m }) => {
      const sql = fs.readFileSync(path.join(dir, f), "utf8");
      return { version: f.replace(/\.sql$/, ""), n: Number(m[1]), sql, checksum: sha256(sql) };
    })
    .sort((a, b) => a.n - b.n);
}

/** run = not applied yet · skip = applied and unchanged · drift = applied, file edited since. */
export function plan(files, applied) {
  const seen = new Map(applied.map(r => [r.version, r.checksum]));
  return files.map(f => !seen.has(f.version) ? { ...f, action: "run" }
    : { ...f, action: seen.get(f.version) === f.checksum ? "skip" : "drift" });
}

export async function runMigrations(pool, { dir = path.resolve(import.meta.dirname, "migrations"), log = () => {} } = {}) {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);

    const schema = await client.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'progress'");
    if (!schema.rowCount) {
      throw new Error('schema "progress" does not exist. Run the bootstrap once with admin credentials: node src/bootstrap.js');
    }
    await client.query(`CREATE TABLE IF NOT EXISTS progress.schema_migrations (
      version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);

    const applied = (await client.query("SELECT version, checksum FROM progress.schema_migrations")).rows;
    let ran = 0;
    for (const step of plan(discover(dir), applied)) {
      if (step.action === "drift") throw new Error(`${step.version} was edited after it was applied. Write a new migration instead.`);
      if (step.action === "skip") continue;
      log("info", "applying migration", { version: step.version });
      await client.query("BEGIN");
      try {
        await client.query(step.sql);
        await client.query("INSERT INTO progress.schema_migrations (version, checksum) VALUES ($1, $2)", [step.version, step.checksum]);
        await client.query("COMMIT");
        ran++;
      } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
    }
    log("info", "migrations up to date", { applied: ran });
    return ran;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    client.release();
  }
}
