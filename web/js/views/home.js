import { el, btn, ring } from "../lib/dom.js";
import { esc } from "../lib/security.js";
import { CACHE, UI, summaryFor } from "../lib/store.js";
import { mount } from "../lib/hero3d.js";

export function homeView(host) {
  const hero = el("section", "");
  hero.id = "hero";
  const txt = el("div", "herotext", `
    <p class="kicker">three tracks · one study system</p>
    <h1>Everything you need to pass, in the order you need it.</h1>
    <p class="lede">Spaced-repetition cards, weighted mock exams, a day-by-day plan and a tutor that
      already knows which domains you are weakest in. Progress syncs to your account, so you can
      study on one device and carry on from another.</p>`);
  const row = el("div", "btnrow");
  row.appendChild(btn("btn pri", "Resume studying",
    () => location.hash = `#/${UI.track}/${(summaryFor()?.due || 0) ? "cards" : "road"}`));
  row.appendChild(btn("btn", "Take a mock exam", () => location.hash = `#/${UI.track}/exam`));
  txt.appendChild(row);

  const stage = el("div", "");
  stage.id = "stage";
  hero.appendChild(txt);
  hero.appendChild(stage);
  host.appendChild(hero);
  mount(stage);

  const s = CACHE.summary;
  const due = Object.values(s?.tracks || {}).reduce((a, t) => a + t.due, 0);
  const mocks = Object.values(s?.tracks || {}).reduce((a, t) => a + t.exams.count, 0);
  const strip = el("div", "panel", `<div class="grid g3" style="gap:20px">
    <div class="stat"><b>${s?.overall ?? 0}%</b><span>combined readiness across all tracks</span></div>
    <div class="stat"><b>${due}</b><span>cards due for review right now</span></div>
    <div class="stat"><b>${mocks}</b><span>mock exams completed</span></div></div>`);
  strip.style.marginTop = "6px";
  host.appendChild(strip);

  host.appendChild(el("h2", "", "Tracks"));
  const g = el("div", "grid g3");
  for (const t of CACHE.tracks) {
    const ts = s?.tracks?.[t.id];
    const c = el("button", "track", `
      <i class="edge" style="background:${esc(t.hex)}"></i>
      <div class="code" style="color:${esc(t.hex)}">${esc(t.code)}</div>
      <h3>${esc(t.name)}</h3>
      <div class="blurb">${esc(t.blurb)}</div>
      <div class="ringwrap">
        ${ring(ts?.score || 0, t.hex)}
        <div style="flex:1">
          <div class="small" style="margin-bottom:4px">${ts?.roadmap.done || 0} of ${t.total_days} days done</div>
          <div class="bar"><i style="width:${(ts?.roadmap.done || 0) / t.total_days * 100}%;background:${esc(t.hex)}"></i></div>
          <div class="faint" style="font-size:11.5px;margin-top:6px">${t.counts.cards} cards · ${t.counts.questions} questions${ts?.due ? " · " + ts.due + " due" : ""}</div>
        </div>
      </div>`);
    c.addEventListener("click", () => { location.hash = `#/${t.id}/road`; });
    g.appendChild(c);
  }
  host.appendChild(g);

  host.appendChild(el("h2", "", "How to use this"));
  const how = el("div", "grid g3");
  [["Plan", "Follow the day-by-day track. Each day lists what to learn, the labs to actually run, and the trap the exam sets."],
   ["Cards & Quiz", "Cards use spaced repetition, so what you nearly forgot comes back first. Every missed question goes into a drill pool."],
   ["Exam & Tutor", "Mocks mirror the published domain weights and are graded server-side. The tutor sees your scores — ask it what to fix next."]
  ].forEach(([h, b]) => how.appendChild(el("div", "panel", `<h3>${esc(h)}</h3><div class="small">${esc(b)}</div>`)));
  host.appendChild(how);
}
