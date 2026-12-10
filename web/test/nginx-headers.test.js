import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const raw = fs.readFileSync(new URL("../nginx.conf.template", import.meta.url), "utf8");
const conf = raw.replace(/^\s*#.*$/gm, ""); // comments may mention directives; only real ones count

/** Return the body of every `location ... { ... }` block. */
function locations(src) {
  const out = []; const re = /location\s+[^{]+\{/g; let m;
  while ((m = re.exec(src))) {
    let depth = 1, i = re.lastIndex;
    while (depth && i < src.length) { depth += src[i] === "{" ? 1 : src[i] === "}" ? -1 : 0; i++; }
    out.push(src.slice(m.index, i));
  }
  return out;
}

test("security headers are declared at server level", () => {
  const server = conf.split(/location\s/)[0];
  for (const h of ["Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy"])
    assert.match(server, new RegExp(`add_header\\s+${h}\\s`), `${h} missing at server level`);
});

test("no location block uses add_header (it would silently drop the CSP for that path)", () => {
  for (const loc of locations(conf))
    assert.ok(!/^\s*add_header\s/m.test(loc.replace(/^[^{]*\{/, "")), `add_header found in: ${loc.split("{")[0].trim()}`);
});

test("upstream is resolved at request time, not frozen at startup", () => {
  assert.match(conf, /resolver\s+\$\{DNS_RESOLVER\}/);
  assert.match(conf, /set \$api_upstream/);
  assert.doesNotMatch(conf, /proxy_pass\s+http:\/\/api:8080/);
});

test("SSE settings survive: buffering off, long read timeout", () => {
  assert.match(conf, /proxy_buffering off/);
  assert.match(conf, /proxy_read_timeout 300s/);
});
