#!/usr/bin/env node
/**
 * Turns the content banks (d_*.js) into services/api/src/content/data.json.
 *
 *   node services/api/content-src/generate-content.cjs [--accept-changes]
 *
 * The flashcards, questions, roadmap and cheat-sheet commands are static and
 * identical for every user, so they ship INSIDE the api image instead of
 * living in the database. The database holds only per-user data.
 *
 * IDS ARE STABLE. progress rows (card reviews, question attempts) store card
 * and question ids, so an id must always mean the same card. Each track owns
 * an id range (az104 1001-1999, awssaa 2001-2999, kcna 3001-3999) and ids are
 * assigned by position inside that range, which means:
 *   - appending a card to the END of a track's list is always safe;
 *   - inserting or reordering shifts later ids, and is refused;
 *   - ids.lock.json records a fingerprint of every id ever issued, so the
 *     refusal is mechanical, not a matter of remembering.
 * Pass --accept-changes only when you knowingly want to re-map ids.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createHash } = require("crypto");

const HERE = __dirname;
const OUT = path.join(HERE, "..", "src", "content", "data.json");
const LOCK = path.join(HERE, "ids.lock.json");
const ACCEPT = process.argv.includes("--accept-changes");

const BANKS = ["d_az.js", "d_kcna_cards.js", "d_kcna_rest.js", "d_aws_cards.js", "d_aws_rest.js"];
const NAMES = ["AZ_DOMS","AZ_CARDS","AZ_QS","AZ_ROAD","AZ_CHEAT",
               "AW_DOMS","AW_CARDS","AW_QS","AW_ROAD","AW_CHEAT",
               "KC_DOMS","KC_CARDS","KC_QS","KC_ROAD","KC_CHEAT"];
const ctx = vm.createContext({ __out: {} });
// The banks use top-level `const`, which does not attach to the context object,
// so they are concatenated into one script and exported explicitly at the end.
const src = BANKS.map(f => fs.readFileSync(path.join(HERE, f), "utf8")).join("\n")
          + "\n" + NAMES.map(n => `__out.${n} = ${n};`).join("\n");
vm.runInContext(src, ctx);
const BANK = ctx.__out;
for (const n of NAMES) if (!BANK[n]) throw new Error("bank export missing: " + n);

const TRACKS = [
  { id:"az104", base:1000, code:"AZ-104", name:"Azure Administrator", vendor:"Microsoft",
    blurb:"Identity, governance, storage, compute, networking and monitoring in Azure.",
    hex:"#3C8BE8", cli:"az", len:"100 min · 40–60 questions", pass:"700 / 1000", days:25, order:1,
    doms:BANK.AZ_DOMS, cards:BANK.AZ_CARDS, qs:BANK.AZ_QS, road:BANK.AZ_ROAD, cheat:BANK.AZ_CHEAT,
    weights:{identity:.23, compute:.23, storage:.18, network:.18, monitor:.18} },
  { id:"awssaa", base:2000, code:"SAA-C03", name:"AWS Solutions Architect", vendor:"Amazon Web Services",
    blurb:"Secure, resilient, high-performing and cost-optimised architecture on AWS.",
    hex:"#F0912B", cli:"aws", len:"130 min · 65 questions", pass:"720 / 1000", days:30, order:2,
    doms:BANK.AW_DOMS, cards:BANK.AW_CARDS, qs:BANK.AW_QS, road:BANK.AW_ROAD, cheat:BANK.AW_CHEAT,
    weights:{secure:.30, resilient:.26, performance:.24, cost:.20} },
  { id:"kcna", base:3000, code:"KCNA", name:"Kubernetes & Cloud Native", vendor:"CNCF / Linux Foundation",
    blurb:"Kubernetes fundamentals, orchestration and the cloud native ecosystem.",
    hex:"#2FBFA0", cli:"kubectl", len:"90 min · 60 questions", pass:"75%", days:20, order:3,
    doms:BANK.KC_DOMS, cards:BANK.KC_CARDS, qs:BANK.KC_QS, road:BANK.KC_ROAD, cheat:BANK.KC_CHEAT,
    weights:{fundamentals:.46, orchestration:.22, architecture:.16, observability:.08, delivery:.08} }
];

const fingerprint = (...parts) =>
  createHash("sha1").update(parts.map(p => String(p).toLowerCase().replace(/\s+/g, " ").trim().slice(0, 24)).join("|")).digest("hex").slice(0, 10);

const fp = { cards: {}, questions: {}, commands: {} };
const totals = { cards: 0, qs: 0, road: 0, cmd: 0 };
const tracks = [];

for (const t of TRACKS) {
  const wsum = Object.values(t.weights).reduce((a, b) => a + b, 0);
  if (Math.abs(wsum - 1) > 0.001) throw new Error(`${t.id}: weights sum to ${wsum}, not 1`);

  const domains = Object.keys(t.doms).map((key, i) => {
    const [name, label, hex, range] = t.doms[key];
    if (t.weights[key] === undefined) throw new Error(`${t.id}: domain ${key} has no sampling weight`);
    return { key, name, weight_label: label, weight: Number(t.weights[key].toFixed(3)), hex, day_range: range, sort_order: i };
  });

  const room = (list, what) => { if (list.length >= 1000) throw new Error(`${t.id}: more than 999 ${what}; widen the id range`); };
  room(t.cards, "cards"); room(t.qs, "questions"); room(t.cheat, "commands");

  const cards = t.cards.map(([dom, front, back], i) => {
    if (!t.doms[dom]) throw new Error(`${t.id}: card references unknown domain ${dom}`);
    const id = t.base + i + 1; fp.cards[id] = fingerprint(dom, front); totals.cards++;
    return { id, domain_key: dom, front, back };
  });
  const questions = t.qs.map(([dom, prompt, options, answers, explanation], i) => {
    if (!t.doms[dom]) throw new Error(`${t.id}: question references unknown domain ${dom}`);
    answers.forEach(a => { if (a < 0 || a >= options.length) throw new Error(`${t.id}: answer index ${a} out of range`); });
    const id = t.base + i + 1; fp.questions[id] = fingerprint(dom, prompt); totals.qs++;
    return { id, domain_key: dom, prompt, options, answers, explanation };
  });
  const roadmap = t.road.map(([day, dom, title, learn, labs, project]) => {
    totals.road++;
    return { day, domain_key: dom || null, title, learn, labs, project: project || null };
  });
  const commands = t.cheat.map(([tag, command], i) => {
    const id = t.base + i + 1; fp.commands[id] = fingerprint(tag, command); totals.cmd++;
    return { id, tag, command };
  });

  tracks.push({
    id: t.id, code: t.code, name: t.name, vendor: t.vendor, blurb: t.blurb, hex: t.hex, cli: t.cli,
    exam_length: t.len, pass_mark: t.pass, total_days: t.days, sort_order: t.order,
    domains, cards, questions, roadmap, commands
  });
}

// ---- the append-only guard -------------------------------------------------
const lock = fs.existsSync(LOCK) ? JSON.parse(fs.readFileSync(LOCK, "utf8")) : { cards: {}, questions: {}, commands: {} };
const problems = [];
for (const kind of ["cards", "questions", "commands"]) {
  for (const [id, was] of Object.entries(lock[kind] || {})) {
    if (!(id in fp[kind])) problems.push(`${kind} id ${id} existed before and is now gone`);
    else if (fp[kind][id] !== was) problems.push(`${kind} id ${id} now points at different content`);
  }
}
if (problems.length && !ACCEPT) {
  console.error("REFUSING to write: existing ids would change meaning (users' review history is keyed on them).\n  - " +
    problems.slice(0, 10).join("\n  - ") + (problems.length > 10 ? `\n  ... and ${problems.length - 10} more` : "") +
    "\nAppend new items at the END of a track's list instead of inserting. If you really mean to re-map ids, rerun with --accept-changes.");
  process.exit(1);
}
// Record every id ever issued (the lock only grows, unless changes were accepted).
const merged = ACCEPT ? fp : {
  cards: { ...lock.cards, ...fp.cards }, questions: { ...lock.questions, ...fp.questions }, commands: { ...lock.commands, ...fp.commands }
};
fs.writeFileSync(LOCK, JSON.stringify(merged, null, 1) + "\n");
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ version: 1, tracks }) + "\n");
console.log(`data.json written: ${tracks.length} tracks, ${totals.cards} cards, ${totals.qs} questions, ${totals.road} roadmap days, ${totals.cmd} commands (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
