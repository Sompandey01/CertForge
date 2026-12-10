/**
 * One-time (idempotent) database bootstrap. Run with ADMIN credentials.
 *
 *   node src/bootstrap.js
 *
 * WHY THIS EXISTS. The api creates its own tables at startup, but it can only do
 * that if its database login exists and owns somewhere to put them. Creating a
 * login needs more power than the api should ever hold, so that single step is
 * done here, by the database admin, once per environment:
 *
 *     admin (RDS master)  ->  creates role + schema  ->  hands them to the app role
 *     app role            ->  owns schema "progress"; migrations run as this role
 *
 * After this runs the api never needs, and is never given, the admin password.
 *
 * Environment:
 *   PGHOST PGPORT PGDATABASE PGSSLMODE   where the database is
 *   PGUSER PGPASSWORD                    the APP login to create (the same values the api uses)
 *   DB_ADMIN_USER DB_ADMIN_PASSWORD      the admin login (RDS master secret)
 *
 * Re-running is safe, and is also how a rotated app password is applied.
 */
import pg from "pg";
import { buildPgConfig } from "./db.js";
import { log } from "./lib.js";

export async function bootstrap(env = process.env) {
  for (const k of ["PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD", "DB_ADMIN_USER", "DB_ADMIN_PASSWORD"])
    if (!env[k]) throw new Error(`${k} is required`);

  const app = env.PGUSER;
  const admin = new pg.Client({
    ...buildPgConfig({ ...env, PGUSER: env.DB_ADMIN_USER, PGPASSWORD: env.DB_ADMIN_PASSWORD }),
    connectionTimeoutMillis: 10000
  });
  await admin.connect();
  try {
    // Several instances can start at the same moment (an ASG launching two), and each runs this
    // step. A session-level advisory lock makes them take turns instead of racing on CREATE ROLE.
    await admin.query("SELECT pg_advisory_lock($1)", [727276]);

    // 1. the login. format() quotes the identifier and the password server-side.
    // CREATE may spell out every attribute. ALTER must NOT repeat NOSUPERUSER/NOCREATEDB/...: PostgreSQL
    // refuses an attribute change from a non-superuser even when it is a no-op, and an RDS master
    // user is not a superuser. On re-run only the password (the one thing that rotates) is touched.
    const exists = (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [app])).rowCount > 0;
    const stmt = (await admin.query(exists
      ? "SELECT format('ALTER ROLE %I WITH PASSWORD %L', $1::text, $2::text) AS s"
      : "SELECT format('CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L', $1::text, $2::text) AS s",
      [app, env.PGPASSWORD])).rows[0].s;
    await admin.query(stmt);
    log("info", exists ? "app role password refreshed" : "app role created", { role: app });

    // 2. On RDS the master is not a true superuser: to hand ownership to another role it must
    //    first be allowed to act as that role. Harmless (and redundant) where it is a superuser.
    await admin.query(`GRANT ${pg.escapeIdentifier(app)} TO CURRENT_USER`).catch(e => log("warn", "could not grant role membership (fine if superuser)", { err: e.message }));

    // 3. the one schema the app owns
    const hasSchema = (await admin.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'progress'")).rowCount > 0;
    await admin.query(hasSchema
      ? `ALTER SCHEMA progress OWNER TO ${pg.escapeIdentifier(app)}`
      : `CREATE SCHEMA progress AUTHORIZATION ${pg.escapeIdentifier(app)}`);

    // 4. guard rails
    await admin.query(`GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(env.PGDATABASE)} TO ${pg.escapeIdentifier(app)}`);
    await admin.query(`ALTER ROLE ${pg.escapeIdentifier(app)} SET statement_timeout = '30s'`);
    await admin.query(`ALTER ROLE ${pg.escapeIdentifier(app)} SET idle_in_transaction_session_timeout = '30s'`);
    log("info", "bootstrap complete", { role: app, schema: "progress" });
  } finally {
    await admin.query("SELECT pg_advisory_unlock($1)", [727276]).catch(() => {});
    await admin.end();
  }
}

// run directly: `node src/bootstrap.js`
if (import.meta.url === `file://${process.argv[1]}`) {
  bootstrap().catch(e => { log("error", "bootstrap failed", { err: e.message }); process.exit(1); });
}
