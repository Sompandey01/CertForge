import { api } from "../lib/api.js";
import { el, btn, toast, skeleton } from "../lib/dom.js";
import { esc } from "../lib/security.js";
import { UI, track, summaryFor, domainName, domainHex, shuffle, emit, CACHE } from "../lib/store.js";

const LETTERS = "abcdefgh";

export async function startQuiz({ domain = null, count = 10, drill = false } = {}) {
  try {
    let questions;
    if (drill) {
      const { questionIds } = await api.drill(UI.track, count);
      if (!questionIds.length) return toast("Nothing in the drill pool yet — answer a few questions first");
      questions = (await api.questions(UI.track, { ids: questionIds })).questions;
    } else {
      const all = (await api.questions(UI.track, { domain })).questions;
      questions = shuffle(all).slice(0, count);
    }
    if (!questions.length) return toast("No questions match that");
    UI.session = { kind: "quiz", questions, i: 0, chosen: [], verdict: null, correct: 0, domain, drill };
    emit();
  } catch (e) { toast(e.message); }
}

export async function quizView(host) {
  const s = UI.session;
  if (!s || s.kind !== "quiz") return launcher(host);
  if (s.i >= s.questions.length) return finished(host, s);
  return live(host, s);
}

function launcher(host) {
  const t = track();
  const sum = summaryFor();
  const attempts = Object.values(sum?.domains || {}).reduce((a, d) => a + d.attempts, 0);
  const correct = Object.values(sum?.domains || {}).reduce((a, d) => a + d.correct, 0);

  host.appendChild(el("div", "", `<h1>Question practice</h1>
    <p class="lede">${t.counts.questions} exam-style questions with explanations. Answers are checked
      on the server, and every miss goes into a drill pool so you meet it again until it sticks.</p>`));

  const g = el("div", "grid g3");
  g.appendChild(el("div", "panel", `<div class="stat"><b>${attempts}</b><span>answers recorded</span></div>`));
  g.appendChild(el("div", "panel", `<div class="stat"><b>${attempts ? Math.round(correct / attempts * 100) + "%" : "—"}</b><span>accuracy</span></div>`));
  g.appendChild(el("div", "panel", `<div class="stat"><b>${sum?.streak.best ?? 0}</b><span>best streak</span></div>`));
  host.appendChild(g);

  const row = el("div", "btnrow");
  row.appendChild(btn("btn pri", "Mixed set of 10", () => startQuiz({ count: 10 })));
  row.appendChild(btn("btn", "Drill my weak spots", () => startQuiz({ count: 12, drill: true })));
  host.appendChild(row);

  host.appendChild(el("h2", "", "By domain"));
  const dg = el("div", "grid g2");
  for (const d of t.domains) {
    const ds = sum?.domains?.[d.key];
    const acc = ds?.attempts ? Math.round(ds.correct / ds.attempts * 100) : null;
    const b = el("button", "track", `
      <i class="edge" style="background:${esc(d.hex)}"></i>
      <h3 style="font-size:16px">${esc(d.name)}</h3>
      <div class="small">${esc(d.weight_label)} of the exam · ${acc === null ? "not attempted" : acc + "% accuracy"}</div>
      <div class="bar" style="margin-top:12px"><i style="width:${acc || 0}%;background:${esc(d.hex)}"></i></div>`);
    b.addEventListener("click", () => startQuiz({ domain: d.key, count: 10 }));
    dg.appendChild(b);
  }
  host.appendChild(dg);
}

function live(host, s) {
  const q = s.questions[s.i];
  const multi = q.answer_count > 1;
  const v = s.verdict;

  const w = el("div", "studywrap");
  w.appendChild(el("div", "metaline", `
    <span class="chip dot" style="color:${esc(domainHex(UI.track, q.domain_key))}">${esc(domainName(UI.track, q.domain_key))}</span>
    <span>${s.i + 1} of ${s.questions.length}</span>
    ${multi ? `<span style="color:var(--warn)">choose ${q.answer_count}</span>` : ""}`));

  const prog = el("div", "progline");
  s.questions.forEach((_, i) => prog.appendChild(el("i", i < s.i ? "done" : i === s.i ? "now" : "")));
  w.appendChild(prog);

  const card = el("div", "qcard");
  card.appendChild(el("div", "qtext", esc(q.prompt)));
  const opts = el("div", "opts");
  q.options.forEach((text, i) => {
    let cls = "opt";
    if (v) {
      if (v.answers.includes(i)) cls += " ok";
      else if (s.chosen.includes(i)) cls += " no";
    } else if (s.chosen.includes(i)) cls += " sel";
    const b = el("button", cls, `<span class="k">${LETTERS[i]}</span><span>${esc(text)}</span>`);
    b.type = "button";
    b.disabled = !!v;
    b.addEventListener("click", () => {
      s.chosen = multi
        ? (s.chosen.includes(i) ? s.chosen.filter(x => x !== i) : s.chosen.concat(i))
        : [i];
      emit();
    });
    opts.appendChild(b);
  });
  card.appendChild(opts);

  if (v) card.appendChild(el("div", "verdict " + (v.correct ? "ok" : "no"),
    `<b>${v.correct ? "Correct" : "Not quite"}</b>${esc(v.explanation)}`));
  w.appendChild(card);

  const row = el("div", "btnrow");
  if (!v) {
    const check = btn("btn pri", "Check answer", async () => {
      check.disabled = true;
      try {
        // Grading happens server-side, so the correct answers were never in
        // the page for this question until the moment they are revealed.
        const res = await api.grade(UI.track, [{ questionId: q.id, chosen: s.chosen }]);
        s.verdict = res.results[0];
        if (s.verdict.correct) s.correct++;
        await api.answers({ trackId: UI.track, answers: [{ questionId: q.id, domainKey: q.domain_key, correct: s.verdict.correct }] });
        emit();
      } catch (e) { toast(e.message); check.disabled = false; }
    });
    check.disabled = !s.chosen.length;
    row.appendChild(check);
  } else {
    row.appendChild(btn("btn pri", s.i === s.questions.length - 1 ? "See result" : "Next question", () => {
      s.i++; s.chosen = []; s.verdict = null; emit();
    }));
    row.appendChild(btn("btn gho", "Ask the tutor why", () => {
      UI.pendingTutorPrompt = `I got this wrong. Explain the reasoning and how to spot this pattern next time.\n\nQuestion: ${q.prompt}\nCorrect answer: ${v.answers.map(i => q.options[i]).join("; ")}`;
      location.hash = `#/${UI.track}/tutor`;
    }));
  }
  row.appendChild(btn("btn gho", "End", () => { UI.session = null; emit(); }));
  w.appendChild(row);
  host.appendChild(w);
}

async function finished(host, s) {
  const pct = Math.round(s.correct / s.questions.length * 100);
  host.appendChild(el("div", "empty", `
    <div class="scorebig" style="color:${pct >= 80 ? "var(--pass)" : pct >= 60 ? "var(--warn)" : "var(--fail)"}">${pct}%</div>
    <p class="lede" style="margin:12px auto 0">${s.correct} of ${s.questions.length} correct.</p>`));
  const row = el("div", "btnrow");
  row.style.justifyContent = "center";
  row.appendChild(btn("btn pri", "Another set", () => startQuiz({ domain: s.domain, count: 10, drill: s.drill })));
  row.appendChild(btn("btn", "Drill my misses", () => startQuiz({ count: 12, drill: true })));
  row.appendChild(btn("btn gho", "Back", () => { UI.session = null; emit(); }));
  host.appendChild(row);
  try { CACHE.summary = await api.summary(); } catch {}
}
