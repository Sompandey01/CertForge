/**
 * Contract test: the browser's calls vs the routes the api declares.
 *
 * A route renamed on one side silently breaks the other, and nothing fails until a
 * user clicks the button. This walks every request web/js/lib/api.js can make and
 * asserts a matching route is declared. The api mounts each router under the same
 * prefix the old services used, so the frontend never knew they were merged.
 *
 *   node tools/contract-test.js
 */
const fs = require("fs");

// Routes declared in the api: [file, mount prefix].
const FILES = [
  ["services/api/src/app.js", ""],
  ["services/api/src/auth.js", "/api/auth"],
  ["services/api/src/content/routes.js", "/api/content"],
  ["services/api/src/progress/routes.js", "/api/progress"],
  ["services/api/src/tutor-proxy.js", "/api/tutor"]
];
function routes(file, prefix) {
  const src = fs.readFileSync(file, "utf8");
  return [...src.matchAll(/\b(?:app|router)\.(get|post|put|delete)\(\s*"([^"]+)"/g)]
    .map(m => ({ method: m[1].toUpperCase(), path: prefix + m[2] }));
}
const all = FILES.flatMap(([f, p]) => routes(f, p));

// Collect calls the browser makes.
const api = fs.readFileSync("web/js/lib/api.js", "utf8");
const calls = [];
for (const m of api.matchAll(/request\(\s*(`[^`]+`|"[^"]+")\s*(?:,\s*\{([^}]*)\})?/g)) {
  // request() prepends /api, and template holes may carry a query suffix.
  let p = "/api" + m[1].slice(1, -1).replace(/\$\{[^}]+\}/g, ":x");
  p = p.split("?")[0].replace(/([a-z])(:x)+$/i, "$1");
  const method = /method:\s*"(\w+)"/.exec(m[2] || "")?.[1] || "GET";
  calls.push({ method, path: p });
}
calls.push({ method: "POST", path: "/api/tutor/chat" });   // streamTutor uses raw fetch

const norm = p => p.replace(/:[a-zA-Z_]+/g, ":p").replace(/\/+$/, "") || "/";
const declared = new Set(all.map(r => r.method + " " + norm(r.path)));

let bad = 0;
console.log("frontend call".padEnd(42) + "→ status");
for (const c of calls) {
  const key = c.method + " " + norm(c.path);
  const ok = declared.has(key);
  if (!ok) { bad++; console.log((c.method + " " + c.path).padEnd(42) + "→ NO MATCHING ROUTE"); }
  else console.log((c.method + " " + c.path).padEnd(42) + "→ ok");
}
console.log("\nroutes declared:", all.length, "| frontend calls:", calls.length, "|", bad ? bad + " BROKEN" : "contract intact");
process.exit(bad ? 1 : 0);
