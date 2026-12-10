import { api } from "../lib/api.js";
import { el, toast, skeleton } from "../lib/dom.js";
import { esc } from "../lib/security.js";
import { UI, track, domainName, domainHex } from "../lib/store.js";

export async function referenceView(host) {
  const t = track();
  host.appendChild(el("div", "", `<h1>Reference</h1>
    <p class="lede">Every card, question and command in the ${esc(t.code)} track, searched server-side
      with Postgres full-text for prose and trigram matching for commands — so
      <span class="mono">kubectl get po</span> finds what you meant.</p>`));

  const inp = document.createElement("input");
  inp.id = "find"; inp.type = "search"; inp.maxLength = 80;
  inp.placeholder = `Search ${t.counts.cards} cards, ${t.counts.questions} questions and ${t.counts.commands} commands…`;
  inp.setAttribute("aria-label", "Search the reference");
  host.appendChild(inp);

  const res = el("div", "");
  res.style.marginTop = "18px";
  host.appendChild(res);

  let commands = [];
  try { commands = (await api.commands(UI.track)).commands; } catch (e) { toast(e.message); }
  draw({ cards: [], questions: [], commands });

  let deb, seq = 0;
  inp.addEventListener("input", () => {
    clearTimeout(deb);
    const term = inp.value.trim();
    deb = setTimeout(async () => {
      if (term.length < 2) return draw({ cards: [], questions: [], commands });
      const mine = ++seq;
      skeleton(res, 4);
      try {
        const r = await api.search(UI.track, term);
        if (mine !== seq) return;   // a newer keystroke already won
        draw(r, term);
      } catch { if (mine === seq) draw({ cards: [], questions: [], commands }, term); }
    }, 180);
  });

  function draw(r, term) {
    res.innerHTML = "";
    if (r.cards?.length) {
      res.appendChild(el("h2", "", `Cards (${r.cards.length})`));
      for (const c of r.cards) {
        const p = el("div", "panel", `
          <div class="chip dot" style="color:${esc(domainHex(UI.track, c.domain_key))};margin-bottom:8px">${esc(domainName(UI.track, c.domain_key))}</div>
          <h3>${esc(c.front)}</h3><div class="small">${esc(c.back)}</div>`);
        p.style.marginBottom = "10px";
        res.appendChild(p);
      }
    }
    if (r.questions?.length) {
      res.appendChild(el("h2", "", `Questions (${r.questions.length})`));
      for (const q of r.questions) {
        const p = el("div", "panel", `
          <h3 style="font-weight:500">${esc(q.prompt)}</h3>
          <div class="small" style="color:var(--pass);margin:6px 0">${esc(q.answers.map(i => q.options[i]).join("; "))}</div>
          <div class="small">${esc(q.explanation)}</div>`);
        p.style.marginBottom = "10px";
        res.appendChild(p);
      }
    }
    const cmds = r.commands || [];
    res.appendChild(el("h2", "", term ? `Commands (${cmds.length})` : `${t.cli} commands`));
    if (!cmds.length) { res.appendChild(el("div", "empty", "Nothing matched. Try a shorter term.")); return; }
    const box = el("div", "panel");
    for (const c of cmds.slice(0, 80)) {
      const row = el("div", "cmd", `<span class="tagk">${esc(c.tag)}</span><code>${esc(c.command)}</code>`);
      row.title = "Click to copy";
      row.addEventListener("click", () => {
        navigator.clipboard?.writeText(c.command).then(() => toast("Copied")).catch(() => {});
      });
      box.appendChild(row);
    }
    res.appendChild(box);
  }
}
