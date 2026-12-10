import { api } from "../lib/api.js";
import { el, btn, toast } from "../lib/dom.js";
import { esc } from "../lib/security.js";
import { UI, CACHE, track, summaryFor, domainName, domainHex, emit } from "../lib/store.js";

const LETTERS = "abcdefgh";
let ticker = null;

export function stopTimer() { clearInterval(ticker); ticker = null; }

export async function startExam(count) {
  try {
    // The server samples by domain weight and returns questions WITHOUT the
    // answers, so a mock in progress cannot be read out of the page source.
    const { questions } = await api.examSet(UI.track, count);
    UI.session = {
      kind: "exam", questions, i: 0, answers: {}, flags: {},
      start: Date.now(), limitMs: Math.round(questions.length * 2) * 60000,
      done: false, result: null
    };
    emit();
  } catch (e) { toast(e.message); }
}

export async function examView(host) {
  const s = UI.session;
  stopTimer();
  if (!s || s.kind !== "exam") return launcher(host);
  if (s.done) return result(host, s);
  return live(host, s);
}

async function launcher(host) {
  const t = track();
  host.appendChild(el("div", "", `<h1>Mock exam</h1>
    <p class="lede">Questions are sampled server-side to match the published domain weights for
      ${esc(t.code)}, the clock runs, and nothing is revealed until you submit.</p>`));

  host.appendChild(el("div", "panel", `<table class="tbl">
    <tr><td>Real exam</td><td>${esc(t.exam_length)}</td></tr>
    <tr><td>Pass mark</td><td>${esc(t.pass_mark)}</td></tr>
    <tr><td>Question bank</td><td>${t.counts.questions} questions</td></tr>
    <tr><td>Weighting</td><td>${t.domains.map(d => esc(d.name.split(" ")[0]) + " " + esc(d.weight_label)).join(" · ")}</td></tr>
  </table>`));

  const row = el("div", "btnrow");
  const n = t.counts.questions;
  [[Math.min(20, n), "Short, 20 questions"], [Math.min(40, n), "Standard, 40 questions"], [n, `Full bank, ${n}`]]
    .forEach(([c, label], i) => row.appendChild(btn("btn" + (i === 1 ? " pri" : ""), label, () => startExam(c))));
  host.appendChild(row);

  try {
    const { exams } = await api.exams(UI.track);
    if (!exams.length) return;
    host.appendChild(el("h2", "", "Previous attempts"));
    const tb = el("div", "panel");
    tb.innerHTML = '<table class="tbl">' + exams.map(e => `
      <tr><td>${esc(new Date(e.taken_at).toLocaleDateString())} · ${e.question_count} questions · ${Math.round(e.seconds / 60)} min</td>
      <td class="mono" style="color:${e.scaled >= 700 ? "var(--pass)" : "var(--fail)"}">${Math.round(e.correct / e.question_count * 100)}% · ${e.scaled}/1000</td></tr>`).join("") + "</table>";
    host.appendChild(tb);
  } catch { /* history is a nicety, not a blocker */ }
}

function live(host, s) {
  const q = s.questions[s.i];
  const multi = q.answer_count > 1;
  const chosen = s.answers[s.i] || [];

  const w = el("div", "studywrap");
  const head = el("div", "metaline", `
    <span>Question ${s.i + 1} of ${s.questions.length}${multi ? " · choose " + q.answer_count : ""}</span>
    <span id="examtimer" class="mono">--:--</span>`);
  head.style.justifyContent = "space-between";
  w.appendChild(head);

  const card = el("div", "qcard");
  card.appendChild(el("div", "qtext", esc(q.prompt)));
  const opts = el("div", "opts");
  q.options.forEach((text, i) => {
    const b = el("button", "opt" + (chosen.includes(i) ? " sel" : ""), `<span class="k">${LETTERS[i]}</span><span>${esc(text)}</span>`);
    b.type = "button";
    b.addEventListener("click", () => {
      const cur = s.answers[s.i] || [];
      s.answers[s.i] = multi ? (cur.includes(i) ? cur.filter(x => x !== i) : cur.concat(i)) : [i];
      emit();
    });
    opts.appendChild(b);
  });
  card.appendChild(opts);
  w.appendChild(card);

  const row = el("div", "btnrow");
  const prev = btn("btn gho", "Previous", () => { s.i--; emit(); });
  prev.disabled = s.i === 0;
  const next = btn("btn", "Next", () => { s.i++; emit(); });
  next.disabled = s.i >= s.questions.length - 1;
  row.appendChild(prev); row.appendChild(next);
  row.appendChild(btn("btn gho", s.flags[s.i] ? "Unflag" : "Flag for review", () => { s.flags[s.i] = !s.flags[s.i]; emit(); }));
  row.appendChild(btn("btn pri", "Submit exam", () => {
    const un = s.questions.filter((_, i) => !(s.answers[i] || []).length).length;
    if (un && !confirm(`${un} question${un > 1 ? "s are" : " is"} unanswered. Submit anyway?`)) return;
    submit(s);
  }));
  w.appendChild(row);

  const nav = el("div", "qnav");
  s.questions.forEach((_, i) => {
    const b = el("button",
      ((s.answers[i] || []).length ? "ans " : "") + (s.flags[i] ? "flag " : "") + (i === s.i ? "cur" : ""),
      String(i + 1));
    b.type = "button";
    b.addEventListener("click", () => { s.i = i; emit(); });
    nav.appendChild(b);
  });
  w.appendChild(nav);
  host.appendChild(w);

  const tick = () => {
    const left = Math.max(0, s.limitMs - (Date.now() - s.start));
    const node = document.querySelector("#examtimer");
    if (!node) return;
    node.textContent = String(Math.floor(left / 60000)).padStart(2, "0") + ":" +
                       String(Math.floor(left % 60000 / 1000)).padStart(2, "0");
    node.classList.toggle("hot", left < 300000);
    if (left <= 0) { stopTimer(); toast("Time is up — submitting"); submit(s); }
  };
  tick();
  ticker = setInterval(tick, 1000);
}

async function submit(s) {
  stopTimer();
  try {
    const payload = s.questions.map((q, i) => ({ questionId: q.id, chosen: s.answers[i] || [] }));
    const graded = await api.grade(UI.track, payload);

    const byDomain = {};
    for (const r of graded.results) {
      byDomain[r.domainKey] = byDomain[r.domainKey] || { n: 0, c: 0 };
      byDomain[r.domainKey].n++;
      if (r.correct) byDomain[r.domainKey].c++;
    }
    const seconds = Math.round((Date.now() - s.start) / 1000);
    const saved = await api.saveExam({
      trackId: UI.track, questionCount: graded.total, correct: graded.correct, seconds, byDomain
    });
    await api.answers({
      trackId: UI.track,
      answers: graded.results.map(r => ({ questionId: r.questionId, domainKey: r.domainKey, correct: r.correct }))
    });
    s.result = { ...graded, byDomain, seconds, scaled: saved.scaled };
    s.done = true;
    CACHE.summary = await api.summary();
    emit();
  } catch (e) { toast("Could not submit: " + e.message); }
}

function result(host, s) {
  const t = track();
  const r = s.result;
  const pct = r.correct / r.total;
  const pass = r.scaled >= 700;

  host.appendChild(el("div", "", `
    <p class="kicker">${esc(t.code)} mock · ${r.total} questions · ${Math.round(r.seconds / 60)} minutes</p>
    <div class="scorebig" style="color:${pass ? "var(--pass)" : "var(--fail)"}">${r.scaled}<span style="font-size:22px;color:var(--faint)"> / 1000</span></div>
    <p class="lede" style="margin-top:10px">${r.correct} of ${r.total} correct (${Math.round(pct * 100)}%).
      ${pass ? "Above the 700 line — keep the streak going and do not stop lab work."
             : "Below the 700 line. The domain breakdown tells you exactly where the marks went."}</p>`));

  host.appendChild(el("h2", "", "By domain"));
  const dp = el("div", "panel");
  const entries = Object.entries(r.byDomain);
  for (const [key, b] of entries) {
    const v = Math.round(b.c / b.n * 100);
    dp.appendChild(el("div", "domrow", `
      <div class="t"><span>${esc(domainName(UI.track, key))}</span>
        <em style="color:${v >= 75 ? "var(--pass)" : v >= 55 ? "var(--warn)" : "var(--fail)"}">${b.c}/${b.n} · ${v}%</em></div>
      <div class="bar"><i style="width:${v}%;background:${esc(domainHex(UI.track, key))}"></i></div>`));
  }
  host.appendChild(dp);

  const weakest = entries.sort((a, b) => a[1].c / a[1].n - b[1].c / b[1].n)[0];
  if (weakest) host.appendChild(el("div", "banner",
    `Weakest domain: <b>${esc(domainName(UI.track, weakest[0]))}</b>. Drill it before your next mock.`));

  host.appendChild(el("h2", "", "Review every miss"));
  const misses = r.results.filter(x => !x.correct);
  if (!misses.length) {
    host.appendChild(el("div", "banner", "Nothing missed. Raise the question count and try again."));
  } else {
    for (const m of misses) {
      const c = el("div", "qcard");
      c.style.marginBottom = "12px";
      c.innerHTML = `
        <div class="metaline"><span class="chip dot" style="color:${esc(domainHex(UI.track, m.domainKey))}">${esc(domainName(UI.track, m.domainKey))}</span></div>
        <div class="qtext" style="font-size:16px">${esc(s.questions.find(q => q.id === m.questionId)?.prompt || "")}</div>
        <div class="small" style="color:var(--fail)">You chose: ${m.chosen.length ? esc(m.chosen.map(i => m.options[i]).join("; ")) : "nothing"}</div>
        <div class="small" style="color:var(--pass);margin-top:4px">Correct: ${esc(m.answers.map(i => m.options[i]).join("; "))}</div>
        <div class="verdict">${esc(m.explanation)}</div>`;
      host.appendChild(c);
    }
  }

  const row = el("div", "btnrow");
  row.appendChild(btn("btn pri", "New mock", () => { UI.session = null; emit(); }));
  row.appendChild(btn("btn", "Drill the misses", async () => {
    const { startQuiz } = await import("./quiz.js");
    UI.session = null;
    location.hash = `#/${UI.track}/quiz`;
    startQuiz({ count: 12, drill: true });
  }));
  row.appendChild(btn("btn gho", "Ask the tutor for a study plan", () => {
    UI.pendingTutorPrompt = `I scored ${Math.round(pct * 100)}% on a ${t.code} mock. My weakest domain was ${domainName(UI.track, weakest?.[0])}. Give me a focused three-day plan to fix it.`;
    location.hash = `#/${UI.track}/tutor`;
  }));
  host.appendChild(row);
}
