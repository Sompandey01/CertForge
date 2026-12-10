import pg from "pg";

import fs from "node:fs";

/**
 * Connection settings come from the standard PG* variables, NOT a URL.
 * Aurora-generated passwords contain characters that break a postgres:// URL
 * unless every one is percent-encoded; discrete variables sidestep that.
 * DATABASE_URL is still honoured as a fallback for quick local runs.
 *
 *   PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE
 *   PGSSLMODE      disable (default) | require | verify-full
 *   PGSSLROOTCERT  CA bundle for verify-full (baked into the image)
 */
export function buildPgConfig(env = process.env, readFile = fs.readFileSync) {
  const cfg = {
    max: Number(env.PG_POOL_MAX || 8),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    application_name: "certforge-api"
  };
  if (env.PGHOST) {
    Object.assign(cfg, {
      host: env.PGHOST, port: Number(env.PGPORT || 5432),
      user: env.PGUSER, password: env.PGPASSWORD, database: env.PGDATABASE
    });
  } else if (env.DATABASE_URL) {
    cfg.connectionString = env.DATABASE_URL;
  } else {
    throw new Error("set PGHOST/PGUSER/PGPASSWORD/PGDATABASE (or DATABASE_URL)");
  }
  const mode = (env.PGSSLMODE || "disable").toLowerCase();
  if (mode === "require") cfg.ssl = { rejectUnauthorized: false };
  else if (mode === "verify-full" || mode === "verify-ca")
    cfg.ssl = { rejectUnauthorized: true, ca: readFile(env.PGSSLROOTCERT || "/etc/ssl/certs/rds-global-bundle.pem", "utf8") };
  else if (mode !== "disable") throw new Error(`unsupported PGSSLMODE "${mode}"`);
  return cfg;
}

export function createPool(env = process.env) {
  const pool = new pg.Pool(buildPgConfig(env));
  pool.on("error", e => {
    process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "idle pg client error", err: e.message }) + "\n");
  });
  return pool;
}

/** On a cold start the database (or a Multi-AZ failover) can be unreachable for a
 *  few seconds. Waiting beats crash-looping and burying the real error in restarts. */
export async function waitForDatabase(pool, { attempts = 30, delayMs = 2000, log = () => {} } = {}) {
  for (let i = 1; i <= attempts; i++) {
    try { await pool.query("SELECT 1"); return; }
    catch (e) {
      if (i === attempts) throw e;
      log("warn", "waiting for database", { attempt: i, err: e.message });
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
}
