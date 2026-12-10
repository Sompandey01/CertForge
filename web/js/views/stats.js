import { api, getToken, setToken } from "../lib/api.js";
import { el, btn, ring, toast, modal } from "../lib/dom.js";
import { esc } from "../lib/security.js";
import { CACHE, UI, emit } from "../lib/store.js";

export async function statsView(host) {
  const s = CACHE.summary;
  host.appendChild(el("div", "", `<h1>Progress</h1>
    <p class="lede">Readiness blends card retention, question accuracy and how far through the plan you
      are — computed on the server so the tutor and this page can never disagree. It is a signal, not a
      prediction; only lab work and mocks tell you the truth.</p>`));

  const g = el("div", "grid g3");
  for (const t of CACHE.tracks) {
    const ts = s?.tracks?.[t.id];
    const attempts = Object.values(ts?.domains || {}).reduce((a, d) => a + d.attempts, 0);
    const correct = Object.values(ts?.domains || {}).reduce((a, d) => a + d.correct, 0);
    const learned = Object.values(ts?.domains || {}).reduce((a, d) => a + d.learned, 0);
    g.appendChild(el("div", "panel", `
      <div class="ringwrap" style="margin-top:0">
        ${ring(ts?.score || 0, t.hex, 62)}
        <div><h3 style="font-size:17px">${esc(t.code)}</h3><div class="small">${esc(t.name)}</div></div>
      </div>
      <table class="tbl" style="margin-top:16px">
        <tr><td>Plan</td><td class="mono">${ts?.roadmap.done || 0}/${t.total_days} days</td></tr>
        <tr><td>Cards learned</td><td class="mono">${learned}/${t.counts.cards}</td></tr>
        <tr><td>Due now</td><td class="mono">${ts?.due || 0}</td></tr>
        <tr><td>Question accuracy</td><td class="mono">${attempts ? Math.round(correct / attempts * 100) + "% of " + attempts : "—"}</td></tr>
        <tr><td>Best streak</td><td class="mono">${ts?.streak.best || 0}</td></tr>
        <tr><td>Mocks taken</td><td class="mono">${ts?.exams.count || 0}${ts?.exams.best ? " · best " + ts.exams.best : ""}</td></tr>
      </table>`));
  }
  host.appendChild(g);

  host.appendChild(el("h2", "", "Domain readiness"));
  for (const t of CACHE.tracks) {
    const ts = s?.tracks?.[t.id];
    const box = el("div", "panel");
    box.style.marginBottom = "12px";
    box.appendChild(el("h3", "", esc(t.code) + " — " + esc(t.name)));
    for (const d of t.domains) {
      const ds = ts?.domains?.[d.key];
      box.appendChild(el("div", "domrow", `
        <div class="t"><span>${esc(d.name)} <span class="faint">· ${esc(d.weight_label)}</span></span><em>${ds?.score ?? 0}%</em></div>
        <div class="bar"><i style="width:${ds?.score ?? 0}%;background:${esc(d.hex)}"></i></div>`));
    }
    host.appendChild(box);
  }

  host.appendChild(el("h2", "", "Your data"));
  const dp = el("div", "panel", `<div class="small">Progress is stored server-side against your account.
    Tutor conversations are never stored at all. Export gives you a JSON copy of everything this
    application knows about you.</div>`);
  const row = el("div", "btnrow");
  row.appendChild(btn("btn", "Export my data", async () => {
    try {
      const [summary, ...exams] = await Promise.all([
        api.summary(),
        ...CACHE.tracks.map(t => api.exams(t.id).then(r => ({ track: t.id, ...r })))
      ]);
      const blob = JSON.stringify({ exported: new Date().toISOString(), summary, exams }, null, 2);
      await navigator.clipboard.writeText(blob);
      toast("Your data is on the clipboard as JSON");
    } catch (e) { toast(e.message); }
  }));
  row.appendChild(btn("btn gho", "Erase all progress", () => {
    if (!confirm("Erase all progress across every track? This cannot be undone.")) return;
    api.wipe().then(async () => {
      CACHE.summary = await api.summary();
      emit();
      toast("Progress erased");
    }).catch(e => toast(e.message));
  }));
  row.appendChild(btn("btn gho", "Sign out", () => { setToken(null); location.reload(); }));
  dp.appendChild(row);
  host.appendChild(dp);
}
