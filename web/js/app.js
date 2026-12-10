/**
 * Entry point. Boot sequence, hash router, and the chrome that surrounds
 * every view (nav rail, breadcrumb, track switcher, account button).
 *
 * The rendering contract, unchanged from v1 and the reason this stays simple:
 * a handler mutates state and calls emit(); the router rebuilds the page from
 * state. There is no diffing, so the screen cannot drift out of sync with the
 * data. The two exceptions are the exam timer and the tutor's streaming
 * bubble, both of which would flicker under a full repaint and both of which
 * own exactly one node.
 */
import { api, setToken, getToken } from "./lib/api.js";
import { $, el, btn, icon, toast } from "./lib/dom.js";
import { esc } from "./lib/security.js";
import { CACHE, UI, onChange, emit } from "./lib/store.js";
import { unmount as unmount3D } from "./lib/hero3d.js";

import { homeView } from "./views/home.js";
import { roadmapView } from "./views/roadmap.js";
import { cardsView, releaseKeys } from "./views/cards.js";
import { quizView } from "./views/quiz.js";
import { examView, stopTimer } from "./views/exam.js";
import { tutorView, abortTutor } from "./views/tutor.js";
import { referenceView } from "./views/reference.js";
import { statsView } from "./views/stats.js";
import { accountSheet } from "./views/account.js";

const NAV = [
  ["home",  "Home",  "M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5"],
  ["road",  "Plan",  "M4 6h16M4 12h10M4 18h13M18 10l3 2-3 2"],
  ["cards", "Cards", "M4 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z M17 8h1a2 2 0 0 1 2 2v8"],
  ["quiz",  "Quiz",  "M9 9a3 3 0 1 1 4 2.8c-.7.3-1 .9-1 1.7v.5M12 17.5h.01"],
  ["exam",  "Exam",  "M12 3v3M5.6 5.6l2.1 2.1M3 12h3M18 12h3M12 21a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM12 10v2.5l1.6 1.6"],
  ["tutor", "Tutor", "M4 5h16v11H9l-5 4z"],
  ["ref",   "Ref",   "M6 4h11a2 2 0 0 1 2 2v14H8a2 2 0 0 1-2-2zM6 17h13"],
  ["stats", "Stats", "M4 20V10M10 20V4M16 20v-7M22 20H2"]
];
const VIEWS = {
  home: homeView, road: roadmapView, cards: cardsView, quiz: quizView,
  exam: examView, tutor: tutorView, ref: referenceView, stats: statsView
};

let ME = null;

/* ------------------------------------------------------------ boot */
(async function boot() {
  const msg = $("#splashmsg");
  try {
    // No token means a guest session. The app is fully usable with no signup;
    // the account sheet later upgrades that same row rather than starting over.
    if (!getToken()) {
      msg.textContent = "starting a session…";
      const r = await api.guest();
      setToken(r.token);
      ME = r.user;
    } else {
      ME = (await api.me()).user;
    }

    msg.textContent = "loading the catalogue…";
    const { tracks } = await api.tracks();
    if (!tracks.length) throw new Error("no certification tracks are loaded — has the database been seeded?");
    CACHE.tracks = tracks;
    CACHE.byId = Object.fromEntries(tracks.map(t => [t.id, t]));

    msg.textContent = "loading your progress…";
    CACHE.summary = await api.summary();

    UI.track = tracks[0].id;
    buildChrome();
    readHash();
    $("#splash").hidden = true;
    $("#shell").hidden = false;
    render();
  } catch (e) {
    // A failed boot must say something useful. "It didn't work" is not useful.
    $("#splash").innerHTML = `
      <div class="sheet" style="max-width:480px">
        <h2>Certforge could not start</h2>
        <p class="small">${esc(e.message)}</p>
        <p class="small faint">Check that the gateway, content and progress services are healthy:
          <span class="mono">docker compose ps</span> and
          <span class="mono">curl localhost:8080/readyz</span>.</p>
      </div>`;
  }
})();

/* ------------------------------------------------------------ chrome */
function buildChrome() {
  const rail = $("#rail");
  rail.innerHTML = "";
  rail.appendChild(el("div", "", '<div id="mark">c</div>'));
  NAV.forEach(([id, label, d], i) => {
    const b = el("button", "navb", icon(d, 19) + `<span>${esc(label)}</span>`);
    b.type = "button";
    b.dataset.v = id;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", () => { location.hash = `#/${UI.track}/${id}`; });
    rail.appendChild(b);
    if (i === 0) rail.appendChild(el("div", "spacer"));
  });

  const sw = $("#switch");
  sw.innerHTML = "";
  for (const t of CACHE.tracks) {
    const b = el("button", "sw", esc(t.code));
    b.type = "button";
    b.dataset.t = t.id;
    b.setAttribute("role", "tab");
    b.addEventListener("click", () => { location.hash = `#/${t.id}/${UI.view}`; });
    sw.appendChild(b);
  }

  const acct = $("#account");
  acct.addEventListener("click", () => accountSheet(ME, user => { ME = user; refreshChrome(); }));
  refreshChrome();
}
function refreshChrome() {
  $("#account").textContent = ME && !ME.guest ? (ME.name || "Account") : "Save progress";
  $("#account").className = "btn " + (ME && !ME.guest ? "gho" : "pri");
}

/* ------------------------------------------------------------ router */
function readHash() {
  const m = /^#\/([a-z0-9]{2,20})\/([a-z]+)(?:\/(\d{1,3}))?$/.exec(location.hash || "");
  if (!m || !CACHE.byId[m[1]] || !VIEWS[m[2]]) return false;
  if (UI.track !== m[1]) UI.session = null;     // sessions never cross tracks
  UI.track = m[1];
  UI.view = m[2];
  UI.arg = m[3] ? Number(m[3]) : null;
  return true;
}
addEventListener("hashchange", () => { if (readHash()) render(); });
onChange(() => render());

let renderToken = 0;
async function render() {
  const mine = ++renderToken;

  // Teardown before anything else: a stale render loop, timer or key handler
  // outliving its view is the classic source of ghost behaviour in an SPA.
  unmount3D();
  stopTimer();
  releaseKeys();
  if (UI.view !== "tutor") abortTutor();

  document.documentElement.style.setProperty("--accent", CACHE.byId[UI.track]?.hex || "#B9A7F5");
  document.querySelectorAll(".navb").forEach(b => b.classList.toggle("on", b.dataset.v === UI.view));
  document.querySelectorAll(".sw").forEach(b => b.classList.toggle("on", b.dataset.t === UI.track));

  const t = CACHE.byId[UI.track];
  const label = NAV.find(n => n[0] === UI.view)?.[1] || "Home";
  $("#crumb").innerHTML = ["Certforge", t.code, label + (UI.arg != null ? ` / Day ${UI.arg}` : "")]
    .map((b, i, a) => i === a.length - 1 ? "<b>" + esc(b) + "</b>" : esc(b))
    .join(" <span class='faint'>/</span> ");

  const host = $("#page");
  host.innerHTML = "";
  host.style.maxWidth = UI.view === "tutor" ? "none" : "1120px";
  host.style.padding = UI.view === "tutor" ? "0" : "";

  try {
    await VIEWS[UI.view](host);
  } catch (e) {
    if (mine !== renderToken) return;   // a newer render already replaced us
    host.innerHTML = "";
    host.appendChild(el("div", "banner warn", esc(e.message || "Something went wrong rendering this page.")));
    host.appendChild(btn("btn", "Try again", () => render()));
  }
  if (mine === renderToken) $("#main").scrollTop = 0;
}

/* Keep readiness fresh without a websocket: refresh the summary whenever the
   tab regains focus, which is when a second device's changes matter. */
addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !getToken() || !CACHE.tracks) return;
  try {
    const s = await api.summary();
    CACHE.summary = s;
    if (!UI.session) render();
  } catch { /* a stale summary is not worth interrupting anyone over */ }
});
