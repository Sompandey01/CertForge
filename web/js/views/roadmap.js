import { api } from "../lib/api.js";
import { el, btn, toast, skeleton } from "../lib/dom.js";
import { esc } from "../lib/security.js";
import { CACHE, UI, track, summaryFor, domainName, domainHex, emit } from "../lib/store.js";

const cache = new Map();          // trackId -> days[]
async function days(trackId) {
  if (!cache.has(trackId)) cache.set(trackId, (await api.roadmap(trackId)).days);
  return cache.get(trackId);
}

export async function roadmapView(host) {
  const t = track();
  skeleton(host, 6);
  let all;
  try { all = await days(UI.track); }
  catch (e) { host.innerHTML = ""; host.appendChild(el("div", "banner warn", esc(e.message))); return; }
  host.innerHTML = "";

  if (UI.arg != null && all.some(d => d.day === UI.arg)) return dayView(host, all.find(d => d.day === UI.arg));

  const sum = summaryFor();
  const done = new Set(sum?.roadmap.days || []);

  host.appendChild(el("div", "", `
    <p class="kicker">${esc(t.vendor)} · ${esc(t.exam_length)} · pass ${esc(t.pass_mark)}</p>
    <h1>${esc(t.code)} in ${t.total_days} days</h1>
    <p class="lede">${esc(t.blurb)} Tick a day off when the labs are done, not when the reading is.</p>`));

  host.appendChild(el("div", "panel", `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
      <div class="small">${done.size} of ${t.total_days} days complete</div>
      <div class="mono faint">${Math.round(done.size / t.total_days * 100)}%</div></div>
    <div class="bar"><i style="width:${done.size / t.total_days * 100}%;background:${esc(t.hex)}"></i></div>`));

  host.appendChild(el("h2", "", "Domain weighting"));
  const dg = el("div", "panel");
  for (const d of t.domains) {
    const sc = sum?.domains?.[d.key]?.score ?? 0;
    dg.appendChild(el("div", "domrow", `
      <div class="t"><span>${esc(d.name)} <span class="faint">· ${esc(d.weight_label)} of the exam</span></span><em>${sc}%</em></div>
      <div class="bar"><i style="width:${sc}%;background:${esc(d.hex)}"></i></div>`));
  }
  host.appendChild(dg);

  host.appendChild(el("h2", "", "The plan"));
  const tl = el("div", "tl");
  for (const d of all) {
    const row = el("div", "tlrow" + (done.has(d.day) ? " done" : ""));
    const b = el("button", "tlbtn", `
      <span class="n">Day ${d.day}</span>
      <span class="ti">${esc(d.title)}</span>
      ${d.project ? '<span class="pj">project</span>' : ""}
      ${d.domain_key ? `<span class="chip dot" style="color:${esc(domainHex(UI.track, d.domain_key))}">${esc(domainName(UI.track, d.domain_key).split(" ")[0])}</span>` : ""}`);
    b.type = "button";
    b.addEventListener("click", () => { location.hash = `#/${UI.track}/road/${d.day}`; });
    row.appendChild(b);
    tl.appendChild(row);
  }
  host.appendChild(tl);
}

function dayView(host, d) {
  const t = track();
  const sum = summaryFor();
  const isDone = (sum?.roadmap.days || []).includes(d.day);

  const back = btn("btn gho", "Back to the plan", () => { location.hash = `#/${UI.track}/road`; });
  back.style.marginBottom = "18px";
  host.appendChild(back);

  host.appendChild(el("div", "", `
    <p class="kicker">Day ${d.day} of ${t.total_days}${d.domain_key ? " · " + esc(domainName(UI.track, d.domain_key)) : ""}</p>
    <h1>${esc(d.title)}</h1>`));

  host.appendChild(el("h2", "", "What to learn"));
  host.appendChild(el("div", "panel", `<div style="line-height:1.7">${esc(d.learn)}</div>`));

  host.appendChild(el("h2", "", "Labs to actually run"));
  host.appendChild(el("div", "panel",
    '<ol class="labs">' + d.labs.map(l => "<li>" + esc(l) + "</li>").join("") + "</ol>"));

  if (d.project) {
    const pj = el("div", "panel", `<h3 style="color:var(--warn)">Project</h3><div class="small" style="color:var(--text)">${esc(d.project)}</div>`);
    pj.style.borderColor = "var(--warn)";
    pj.style.marginTop = "14px";
    host.appendChild(pj);
  }

  const row = el("div", "btnrow");
  row.appendChild(btn("btn " + (isDone ? "" : "pri"), isDone ? "Completed — undo" : "Mark day complete", async () => {
    try {
      await api.markDay(UI.track, d.day, !isDone);
      CACHE.summary = await api.summary();
      emit();
      toast(isDone ? `Day ${d.day} reopened` : `Day ${d.day} marked complete`);
    } catch (e) { toast(e.message); }
  }));
  if (d.domain_key) {
    row.appendChild(btn("btn", "Quiz this domain", async () => {
      const { startQuiz } = await import("./quiz.js");
      location.hash = `#/${UI.track}/quiz`;
      startQuiz({ domain: d.domain_key, count: 10 });
    }));
    row.appendChild(btn("btn", "Cards for this domain", async () => {
      const { startCards } = await import("./cards.js");
      location.hash = `#/${UI.track}/cards`;
      startCards({ domain: d.domain_key });
    }));
  }
  row.appendChild(btn("btn gho", "Ask the tutor about this day", () => {
    UI.pendingTutorPrompt = `Explain the key ideas from day ${d.day} of the ${t.code} plan (${d.title}) and give me three questions to check I understood.`;
    location.hash = `#/${UI.track}/tutor`;
  }));
  host.appendChild(row);
}
