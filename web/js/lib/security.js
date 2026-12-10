/**
 * Output encoding. This is the only place in the browser code that decides
 * what may become markup, which is why it is a module of its own rather than
 * three helpers scattered through the views.
 */
const MAP = { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;", "`":"&#96;" };

/** Strict escape for anything reaching innerHTML. Backticks included, so the
 *  output can never terminate a template literal downstream. */
export const esc = s => String(s ?? "").replace(/[&<>"'`]/g, c => MAP[c]);

/** Same, minus the backtick, so markdown can still find its code fences.
 *  Every genuinely dangerous character is still neutralised. */
const escMd = s => String(s ?? "").replace(/[&<>"']/g, c => MAP[c]);

/**
 * Markdown for model output. Escaping happens FIRST and unconditionally, then
 * a fixed whitelist is applied. There is no construct in that whitelist that
 * emits an attribute, so no href, src or event handler can be produced at all
 * — a successful prompt injection cannot become a script.
 */
export function mdSafe(raw) {
  let t = escMd(raw);
  const blocks = [];
  t = t.replace(/```([\s\S]*?)```/g, (_, code) =>
    "\u0000B" + (blocks.push("<pre><code>" + code.replace(/^\n/, "") + "</code></pre>") - 1) + "\u0000");
  t = t.replace(/`([^`\n]{1,200})`/g, "<code>$1</code>");
  t = t.replace(/\*\*([^*\n]{1,300})\*\*/g, "<strong>$1</strong>");

  let html = "", list = false;
  for (const ln of t.split("\n")) {
    const li = /^\s*[-*]\s+(.*)$/.exec(ln);
    if (li) { if (!list) { html += "<ul>"; list = true; } html += "<li>" + li[1] + "</li>"; continue; }
    if (list) { html += "</ul>"; list = false; }
    if (ln.trim() === "") continue;
    html += "<p>" + ln + "</p>";
  }
  if (list) html += "</ul>";
  return html.replace(/\u0000B(\d+)\u0000/g, (_, i) => blocks[+i]);
}
