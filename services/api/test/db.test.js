import test from "node:test";
import assert from "node:assert/strict";
import { buildPgConfig } from "../src/db.js";

test("uses discrete PG* variables, so passwords never need URL-encoding", () => {
  const nasty = "p@ss/w:rd#?&%";
  const c = buildPgConfig({ PGHOST: "h", PGPORT: "5433", PGUSER: "u", PGPASSWORD: nasty, PGDATABASE: "d" });
  assert.equal(c.password, nasty);
  assert.equal(c.port, 5433);
  assert.equal(c.connectionString, undefined);
  assert.equal(c.ssl, undefined);
});

test("PGSSLMODE: require skips verification, verify-full loads the CA, junk is rejected", () => {
  const base = { PGHOST: "h", PGUSER: "u", PGPASSWORD: "p", PGDATABASE: "d" };
  assert.deepEqual(buildPgConfig({ ...base, PGSSLMODE: "require" }).ssl, { rejectUnauthorized: false });
  const full = buildPgConfig({ ...base, PGSSLMODE: "verify-full", PGSSLROOTCERT: "/x.pem" }, p => "PEM:" + p);
  assert.deepEqual(full.ssl, { rejectUnauthorized: true, ca: "PEM:/x.pem" });
  assert.throws(() => buildPgConfig({ ...base, PGSSLMODE: "bogus" }), /unsupported/);
});

test("falls back to DATABASE_URL, and fails loudly with neither", () => {
  assert.equal(buildPgConfig({ DATABASE_URL: "postgres://a:b@h/d" }).connectionString, "postgres://a:b@h/d");
  assert.throws(() => buildPgConfig({}), /PGHOST/);
});
