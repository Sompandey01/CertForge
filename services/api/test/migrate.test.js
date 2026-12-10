import test from "node:test";
import assert from "node:assert/strict";
import { discover, plan, sha256 } from "../src/migrate.js";

test("discovers numbered files in order and checksums them", () => {
  const files = discover(new URL("../src/migrations", import.meta.url).pathname);
  assert.equal(files[0].version, "0001_init");
  assert.equal(files[0].checksum, sha256(files[0].sql));
});

test("plan: new runs, unchanged skips, edited is drift", () => {
  const f = { version: "0001_x", checksum: "aaa" };
  assert.equal(plan([f], [])[0].action, "run");
  assert.equal(plan([f], [{ version: "0001_x", checksum: "aaa" }])[0].action, "skip");
  assert.equal(plan([f], [{ version: "0001_x", checksum: "bbb" }])[0].action, "drift");
});

test("the migration only touches the progress schema and needs no extension", () => {
  const sql = discover(new URL("../src/migrations", import.meta.url).pathname).map(f => f.sql).join("\n");
  assert.ok(!/CREATE EXTENSION/i.test(sql));
  assert.ok(!/CREATE SCHEMA/i.test(sql), "the schema is created and owned by bootstrap, not by a migration");
  for (const m of sql.matchAll(/CREATE (?:TABLE|INDEX)[^;]*?(?:ON\s+)?(\w+)\./gi)) assert.equal(m[1], "progress");
});
