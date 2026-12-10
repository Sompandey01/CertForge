// runtime.js is deliberately copied into every service (no shared package to
// publish). This keeps the four copies byte-identical.
import fs from "node:fs";
const names = ["api", "tutor"];
const files = names.map(n => [n, fs.readFileSync(`services/${n}/src/runtime.js`, "utf8")]);
const bad = files.filter(([, t]) => t !== files[0][1]).map(([n]) => n);
if (bad.length) { console.error(`runtime.js drifted in: ${bad.join(", ")} (source of truth: services/api/src/runtime.js)`); process.exit(1); }
console.log(`runtime.js identical in ${names.length} services`);
