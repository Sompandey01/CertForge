import { api } from "../lib/api.js";
import { el, btn, icon, ring, toast, skeleton } from "../lib/dom.js";
import { esc } from "../lib/security.js";
import { UI, CACHE, track, summaryFor, domainName, domainHex, shuffle, emit } from "../lib/store.js";

const ARROW_L = "M15 6l-6 6 6 6";
const ARROW_R = "M9 6l6 6-6 6";
const FLIP_ICO = "M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5";

/* ------------------------------------------------------------ session start */
export async function startCards({ domain = null, starred = false } = {}) {
  try {
    const res = starred ? await api.starred(UI.track) : await api.due(UI.track, domain, 40);
    let cards = res.cards;
    // Nothing due is a good problem. Fall back to the whole domain so "study
    // more" never dead-ends on an empty screen.
    if (!cards.length && !starred) {
      cards = (await api.cards(UI.track, domain)).cards;
    }
    if (!cards.length) return toast("No cards match that");
    UI.session = {
      kind: "cards",
      cards: shuffle(cards),
      i: 0,
      flipped: false,
      graded: new Map(),   // cardId -> grade, so revisiting shows what you chose
      requeued: new Set(),
      domain, starred
    };
    emit();
  } catch (e) { toast(e.message); }
}

/* ------------------------------------------------------------ view */
export async function cardsView(host) {
  const t = track();
  const s = UI.session;

  if (!s || s.kind !== "cards") return launcher(host, t);
  if (s.i >= s.cards.length) return finished(host, s);
  return study(host, s);
}

/* ------------------------------------------------------------ launcher */
async function launcher(host, t) {
  const sum = summaryFor();
  host.appendChild(el("div", "", `
    <h1>Flashcards</h1>
    <p class="lede">${t.counts.cards} cards on a five-box spaced repetition schedule. Rate a card
      "again" and it comes back before you leave; rate it "easy" and you will not see it for weeks.</p>`));

  const stats = el("div", "grid g3");
  stats.appendChild(el("div", "panel", `<div class="stat"><b>${sum?.due ?? 0}</b><span>due for review now</span></div>`));
  const learned = Object.values(sum?.domains || {}).reduce((a, d) => a + d.learned, 0);
  stats.appendChild(el("div", "panel", `<div class="stat"><b>${learned}</b><span>in box 3 or higher</span></div>`));
  stats.appendChild(el("div", "panel", `<div class="stat"><b>${sum?.score ?? 0}%</b><span>track readiness</span></div>`));
  host.appendChild(stats);

  const row = el("div", "btnrow");
  row.appendChild(btn("btn pri", "Study cards due now", () => startCards()));
  row.appendChild(btn("btn", "Starred only", () => startCards({ starred: true })));
  host.appendChild(row);

  host.appendChild(el("h2", "", "By domain"));
  const g = el("div", "grid g2");
  for (const d of t.domains) {
    const ds = sum?.domains?.[d.key];
    const b = el("button", "track", `
      <i class="edge" style="background:${esc(d.hex)}"></i>
      <h3 style="font-size:16px">${esc(d.name)}</h3>
      <div class="small">${ds?.cards ?? 0} cards · ${ds?.learned ?? 0} learned · ${esc(d.weight_label)} of the exam</div>
      <div class="bar" style="margin-top:12px"><i style="width:${ds?.cards ? ds.learned / ds.cards * 100 : 0}%;background:${esc(d.hex)}"></i></div>`);
    b.addEventListener("click", () => startCards({ domain: d.key }));
    g.appendChild(b);
  }
  host.appendChild(g);
}

/* ------------------------------------------------------------ study surface */
function study(host, s) {
  const card = s.cards[s.i];
  const w = el("div", "studywrap");

  /* ---- context line ---- */
  w.appendChild(el("div", "metaline", `
    <span class="chip dot" style="color:${esc(domainHex(UI.track, card.domain_key))}">${esc(domainName(UI.track, card.domain_key))}</span>
    <span class="faint">box ${card.box ?? 0}</span>
    ${card.seen ? `<span class="faint">seen ${card.seen}×</span>` : '<span class="faint">new card</span>'}
    ${s.graded.has(card.id) ? '<span style="color:var(--pass)">rated</span>' : ""}`));

  const prog = el("div", "progline");
  s.cards.forEach((c, i) =>
    prog.appendChild(el("i", s.graded.has(c.id) ? "done" : i === s.i ? "now" : "")));
  w.appendChild(prog);

  /* ---- previous / position / next -------------------------------------
     Requested addition. These move through the deck WITHOUT grading, so you
     can look back at the card before the one you just rated. Grading still
     advances automatically, which is what makes a long session fast. */
  const nav = el("div", "cardnav");
  const prev = el("button", "navbtn", icon(ARROW_L, 17));
  prev.type = "button";
  prev.setAttribute("aria-label", "Previous card");
  prev.disabled = s.i === 0;
  prev.addEventListener("click", () => move(-1));

  const pos = el("div", "pos", `<b>${s.i + 1}</b> of ${s.cards.length}`);

  const next = el("button", "navbtn", icon(ARROW_R, 17));
  next.type = "button";
  next.setAttribute("aria-label", "Next card");
  next.disabled = s.i >= s.cards.length - 1;
  next.addEventListener("click", () => move(1));

  nav.appendChild(prev); nav.appendChild(pos); nav.appendChild(next);
  w.appendChild(nav);

  /* ---- the card itself ---- */
  const hint = side => `
    <div class="fliphint">
      <span class="spin">${icon(FLIP_ICO, 13)}</span>
      <span>Click to flip the card</span>
      <span class="key">Space</span>
    </div>`;

  const flip = el("div", "flip");
  const inner = el("div", "flipin" + (s.flipped ? " on" : ""), `
    <div class="face${card.lapses >= 4 ? " leech" : ""}">
      <div class="lbl">Question</div>
      <div class="fq">${esc(card.front)}</div>
      ${hint("front")}
    </div>
    <div class="face back">
      <div class="lbl">Answer</div>
      <div class="fa">${esc(card.back)}</div>
      ${hint("back")}
    </div>`);
  inner.setAttribute("role", "button");
  inner.setAttribute("tabindex", "0");
  inner.setAttribute("aria-label", "Flashcard, activate to flip");
  const doFlip = () => {
    s.flipped = !s.flipped;
    inner.classList.toggle("on", s.flipped);
    rate.style.visibility = s.flipped ? "visible" : "hidden";
  };
  inner.addEventListener("click", doFlip);
  inner.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); doFlip(); }
  });
  flip.appendChild(inner);
  w.appendChild(flip);

  /* ---- grading ---- */
  const rate = el("div", "rate");
  [[1, "Again", "<1d"], [2, "Hard", "1d"], [3, "Good", "2-8d"], [4, "Easy", "18d"]].forEach(([g, label, hintText]) => {
    const b = el("button", "", `<b>${label}</b><span class="faint">${hintText}</span>`);
    b.type = "button";
    b.addEventListener("click", () => grade(g));
    rate.appendChild(b);
  });
  rate.style.visibility = s.flipped ? "visible" : "hidden";
  w.appendChild(rate);

  /* ---- footer ---- */
  const foot = el("div", "btnrow");
  foot.appendChild(btn("btn gho", card.starred ? "★ Starred" : "☆ Star this card", async () => {
    card.starred = !card.starred;
    emit();
    try { await api.star({ cardId: card.id, trackId: UI.track, starred: card.starred }); }
    catch { card.starred = !card.starred; toast("Could not save that"); emit(); }
  }));
  foot.appendChild(btn("btn gho", "Ask the tutor", () => {
    UI.pendingTutorPrompt = `Explain this in more depth and give me a concrete example: ${card.front}`;
    location.hash = `#/${UI.track}/tutor`;
  }));
  foot.appendChild(btn("btn gho", "End session", () => { UI.session = null; emit(); }));
  w.appendChild(foot);

  w.appendChild(el("div", "kbd", `
    <span><b>Space</b> flip</span>
    <span><b>←</b> <b>→</b> move</span>
    <span><b>1</b>–<b>4</b> rate</span>
    <span><b>S</b> star</span>
    <span><b>Esc</b> end</span>`));

  host.appendChild(w);

  /* ---- movement and grading ---- */
  function move(delta) {
    const to = s.i + delta;
    if (to < 0 || to >= s.cards.length) return;
    s.i = to;
    s.flipped = false;
    emit();
  }
  async function grade(g) {
    s.graded.set(card.id, g);
    // Optimistic: advance immediately, reconcile with the server after. A
    // review that fails to save is worth a toast, not a frozen UI.
    if (g === 1 && !s.requeued.has(card.id)) { s.cards.push(card); s.requeued.add(card.id); }
    s.i++;
    s.flipped = false;
    emit();
    try {
      const r = await api.review({ cardId: card.id, trackId: UI.track, grade: g });
      card.box = r.box; card.seen = r.seen; card.lapses = r.lapses;
      if (r.leech) toast("That card has tripped you up four times — worth rewriting in your own words.");
    } catch { toast("Review not saved — check your connection"); }
  }

  /* ---- keyboard ---- */
  attachKeys({
    " ": doFlip,
    ArrowLeft: () => move(-1),
    ArrowRight: () => move(1),
    1: () => s.flipped && grade(1),
    2: () => s.flipped && grade(2),
    3: () => s.flipped && grade(3),
    4: () => s.flipped && grade(4),
    s: () => foot.querySelector("button").click(),
    Escape: () => { UI.session = null; emit(); }
  });
}

/* ------------------------------------------------------------ finished */
function finished(host, s) {
  const rated = s.graded.size;
  host.appendChild(el("div", "empty", `
    <h1>Session done</h1>
    <p class="lede" style="margin:0 auto">${rated} card${rated === 1 ? "" : "s"} rated.
      Your schedule has been updated and saved to your account.</p>`));
  const row = el("div", "btnrow");
  row.style.justifyContent = "center";
  row.appendChild(btn("btn pri", "Study more", () => startCards({ domain: s.domain })));
  row.appendChild(btn("btn", "Switch to questions", () => { UI.session = null; location.hash = `#/${UI.track}/quiz`; }));
  row.appendChild(btn("btn gho", "Back", () => { UI.session = null; emit(); }));
  host.appendChild(row);
}

/* ------------------------------------------------------------ keyboard */
/* One listener, replaced on every render, removed when the view changes.
   Ignored while focus is in a text field so typing in the tutor is unaffected. */
let detach = null;
export function releaseKeys() { if (detach) { detach(); detach = null; } }
function attachKeys(map) {
  releaseKeys();
  const handler = e => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const fn = map[e.key];
    if (!fn) return;
    e.preventDefault();
    fn();
  };
  addEventListener("keydown", handler);
  detach = () => removeEventListener("keydown", handler);
}
