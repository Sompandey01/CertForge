import { api, streamTutor } from "../lib/api.js";
import { el, btn, toast } from "../lib/dom.js";
import { esc, mdSafe } from "../lib/security.js";
import { UI, track, summaryFor } from "../lib/store.js";

const STARTERS = {
  az104: ["What is the difference between a service endpoint and a private endpoint?",
          "Give me three RBAC scenarios and ask me which role fits.",
          "Explain ARM Incremental vs Complete mode with an example.",
          "Quiz me on storage redundancy options."],
  awssaa: ["When do I choose Aurora over RDS Multi-AZ?",
           "Walk me through IAM policy evaluation with SCPs and boundaries.",
           "Give me three cost-optimisation scenarios and ask me which service fits.",
           "Explain gateway vs interface VPC endpoints."],
  kcna: ["Walk me through what happens after kubectl apply.",
         "Explain the difference between a Deployment and a StatefulSet.",
         "Quiz me on RBAC objects and their scopes.",
         "What does each of CRI, CNI and CSI actually standardise?"]
};

function thread() {
  if (!UI.chat[UI.track]) UI.chat[UI.track] = { msgs: [], streaming: false, abort: null, partial: "" };
  return UI.chat[UI.track];
}

export async function tutorView(host) {
  const t = track();
  const c = thread();

  const pane = el("div", ""); pane.id = "chatpane";
  const log = el("div", ""); log.id = "chatlog";
  pane.appendChild(log);

  const bar = el("div", ""); bar.id = "chatbar";
  const prompts = el("div", "prompts");
  (STARTERS[UI.track] || []).forEach(p => prompts.appendChild(btn("", p, () => send(p))));
  bar.appendChild(prompts);

  const form = el("div", ""); form.id = "chatform";
  const ta = document.createElement("textarea");
  ta.id = "chatin"; ta.rows = 1; ta.maxLength = 2000;
  ta.placeholder = `Ask anything about ${t.code}…`;
  ta.setAttribute("aria-label", "Message the tutor");
  const sendBtn = btn("btn pri", "Send", () => { const v = ta.value; ta.value = ""; ta.style.height = "auto"; send(v); });
  ta.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendBtn.click(); }
  });
  ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 170) + "px"; });
  form.appendChild(ta); form.appendChild(sendBtn);
  bar.appendChild(form);
  pane.appendChild(bar);
  host.appendChild(pane);

  paint();
  ta.focus();

  // Health check first, so a missing model is an explained state rather than a
  // failed request in the middle of the first question.
  api.tutorStatus().then(st => {
    UI.tutor = st;
    paint();
  }).catch(() => {
    UI.tutor = { ok: false, provider: "unknown", error: "The tutor service is not responding." };
    paint();
  });

  // A hand-off from another view (a wrong answer, a roadmap day) arrives here.
  if (UI.pendingTutorPrompt) {
    const p = UI.pendingTutorPrompt;
    UI.pendingTutorPrompt = null;
    setTimeout(() => send(p), 80);
  }

  function send(text) {
    text = String(text || "").slice(0, 2000).trim();
    if (!text || c.streaming) return;
    c.msgs.push({ role: "user", content: text });
    c.partial = "";
    c.streaming = true;
    paint();

    c.abort = streamTutor({
      trackId: UI.track,
      messages: c.msgs.map(m => ({ role: m.role, content: m.content })),
      onMeta: meta => { UI.tutor = { ...(UI.tutor || {}), ...meta, ok: true }; },
      onToken: tok => { c.partial += tok; paintPartial(); },
      onError: msg => {
        c.streaming = false;
        c.msgs.push({ role: "assistant", content: msg });
        c.partial = "";
        paint();
      },
      onDone: () => {
        if (!c.streaming) return;
        c.streaming = false;
        if (c.partial) c.msgs.push({ role: "assistant", content: c.partial });
        c.partial = "";
        paint();
      }
    });
  }

  function bubble(role, html) {
    const wrap = el("div", "msgwrap");
    wrap.appendChild(el("div", "msg",
      `<div class="who ${role === "user" ? "u" : "a"}">${role === "user" ? "you" : "ai"}</div>
       <div class="body">${html}</div>`));
    return wrap;
  }

  function paint() {
    log.innerHTML = "";
    if (!c.msgs.length) {
      const st = UI.tutor;
      const provider = st
        ? `<span class="provider${st.ok ? "" : " bad"}">${esc(st.provider || "?")}${st.model ? " · " + esc(st.model) : ""}${st.ok ? "" : " · unavailable"}</span>`
        : '<span class="provider">checking the model…</span>';
      log.appendChild(el("div", "msgwrap", `
        <h1 style="font-size:26px">Tutor for ${esc(t.code)}</h1>
        <p class="lede">It already knows your domain scores and how far through the plan you are, so
          "what should I study next" is a real question here. ${provider}</p>
        ${st && !st.ok ? `<div class="banner warn">${esc(st.error || "The model is not available.")}</div>` : ""}
        <div class="banner" style="margin-top:10px">Conversations are never written to the database.
          They live in this tab and disappear when you reload.</div>`));
    }
    for (const m of c.msgs) {
      log.appendChild(bubble(m.role,
        m.role === "user" ? "<p>" + esc(m.content).replace(/\n/g, "<br>") + "</p>" : mdSafe(m.content)));
    }
    if (c.streaming) {
      const b = bubble("assistant", c.partial
        ? mdSafe(c.partial) + '<span class="cursor"></span>'
        : '<span class="typing"><i></i><i></i><i></i></span>');
      b.id = "streaming";
      log.appendChild(b);
    }
    sendBtn.disabled = c.streaming;
    log.scrollTop = log.scrollHeight;
  }

  // Only the streaming bubble is redrawn per token. Repainting the whole log
  // on every token would fight the scroll position and burn frames.
  function paintPartial() {
    const node = document.querySelector("#streaming .body");
    if (!node) return paint();
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    node.innerHTML = mdSafe(c.partial) + '<span class="cursor"></span>';
    if (atBottom) log.scrollTop = log.scrollHeight;
  }
}

/** Called by the router when leaving the view, so a half-finished answer does
 *  not keep streaming into a detached DOM node. */
export function abortTutor() {
  for (const k in UI.chat) {
    const c = UI.chat[k];
    if (c.streaming && c.abort) { c.abort(); c.streaming = false; if (c.partial) c.msgs.push({ role: "assistant", content: c.partial }); c.partial = ""; }
  }
}
