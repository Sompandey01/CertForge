import { api, setToken, getToken } from "../lib/api.js";
import { el, btn, modal, toast } from "../lib/dom.js";
import { esc } from "../lib/security.js";

/**
 * Sign-in sheet. Registering while holding a guest token UPGRADES that guest
 * row server-side, so everything studied before signing up survives. That is
 * why the guest token is passed along rather than discarded.
 */
export function accountSheet(user, onDone) {
  modal((sheet, close) => {
    if (user && !user.guest) {
      sheet.innerHTML = `<h2>Signed in</h2>
        <p class="small">${esc(user.name || "Learner")} — progress is syncing to your account.</p>`;
      const row = el("div", "btnrow");
      row.appendChild(btn("btn gho", "Sign out", () => { setToken(null); location.reload(); }));
      row.appendChild(btn("btn", "Close", close));
      sheet.appendChild(row);
      return;
    }

    let mode = "register";
    sheet.innerHTML = `<h2>Keep your progress</h2>
      <p class="small">You are studying as a guest. Create an account and everything you have already
      done comes with you — and syncs to any other device you sign in on.</p>`;

    const tabs = el("div", "tabs");
    const bReg = btn("on", "Create account", () => setMode("register"));
    const bLog = btn("", "Sign in", () => setMode("login"));
    tabs.appendChild(bReg); tabs.appendChild(bLog);
    sheet.appendChild(tabs);

    const form = el("div", "");
    const email = field("Email", "email", "you@example.com");
    const pass = field("Password", "password", "at least 10 characters");
    const name = field("Display name", "text", "optional");
    form.appendChild(email.wrap); form.appendChild(pass.wrap); form.appendChild(name.wrap);
    sheet.appendChild(form);

    const err = el("div", "err", "");
    sheet.appendChild(err);

    const row = el("div", "btnrow");
    const go = btn("btn pri", "Create account", submit);
    row.appendChild(go);
    row.appendChild(btn("btn gho", "Not now", close));
    sheet.appendChild(row);

    [email.input, pass.input, name.input].forEach(i =>
      i.addEventListener("keydown", e => { if (e.key === "Enter") submit(); }));

    function setMode(m) {
      mode = m;
      bReg.classList.toggle("on", m === "register");
      bLog.classList.toggle("on", m === "login");
      name.wrap.style.display = m === "register" ? "" : "none";
      go.textContent = m === "register" ? "Create account" : "Sign in";
      err.textContent = "";
    }
    async function submit() {
      err.textContent = "";
      go.disabled = true;
      try {
        const payload = { email: email.input.value.trim(), password: pass.input.value };
        const res = mode === "register"
          ? await api.register({ ...payload, displayName: name.input.value.trim(), guestToken: getToken() })
          : await api.login(payload);
        setToken(res.token);
        close();
        toast(mode === "register" ? "Account created — your progress is safe" : "Signed in");
        onDone(res.user);
      } catch (e) {
        err.textContent = e.message;
      } finally { go.disabled = false; }
    }
  });
}

function field(label, type, placeholder) {
  const wrap = el("label", "field", `<span>${esc(label)}</span>`);
  const input = document.createElement("input");
  input.type = type;
  input.placeholder = placeholder;
  input.autocomplete = type === "password" ? "current-password" : type === "email" ? "email" : "name";
  wrap.appendChild(input);
  return { wrap, input };
}
