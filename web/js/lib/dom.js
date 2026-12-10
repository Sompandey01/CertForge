import { esc } from "./security.js";

export const $ = s => document.querySelector(s);
export const page = () => $("#page");

export function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
}
export function btn(cls, label, onClick) {
  const b = el("button", cls, esc(label));
  b.type = "button";
  if (onClick) b.addEventListener("click", onClick);
  return b;
}
export function icon(path, size = 18) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}"><path d="${path}"/></svg>`;
}

let toastTimer;
export function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;              // textContent, never innerHTML
  t.classList.add("up");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("up"), 2600);
}

export function ring(pct, color, size = 54) {
  const c = Math.max(0, Math.min(100, Math.round(pct)));
  return `<div class="ring2" style="width:${size}px;height:${size}px;background:conic-gradient(${esc(color)} ${c * 3.6}deg, var(--surf3) 0);">
    <div style="width:${size - 9}px;height:${size - 9}px;border-radius:50%;background:var(--surf);display:grid;place-items:center;">
      <i style="font-size:${size > 50 ? 13 : 11}px">${c}</i></div></div>`;
}

export function skeleton(host, lines = 4) {
  host.innerHTML = "";
  const box = el("div", "panel");
  for (let i = 0; i < lines; i++) {
    const s = el("div", "skel line");
    s.style.width = (55 + Math.random() * 40).toFixed(0) + "%";
    box.appendChild(s);
  }
  host.appendChild(box);
}

export function modal(build) {
  const host = $("#modal");
  host.innerHTML = "";
  host.hidden = false;
  const sheet = el("div", "sheet");
  build(sheet, () => { host.hidden = true; host.innerHTML = ""; });
  host.appendChild(sheet);
  host.onclick = e => { if (e.target === host) { host.hidden = true; host.innerHTML = ""; } };
}
