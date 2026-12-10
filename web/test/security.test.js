import { test } from "node:test";
import assert from "node:assert/strict";
import { esc, mdSafe } from "../js/lib/security.js";

test("esc neutralises every dangerous character", () => {
  const out = esc(`<img src=x onerror="alert(1)">\``);
  assert.ok(!out.includes("<") && !out.includes('"') && !out.includes("`"), out);
});

test("mdSafe escapes before it formats", () => {
  const out = mdSafe("<script>alert(1)</script> **bold** `code`\n- item");
  assert.ok(out.includes("&lt;script&gt;"), out);
  assert.ok(!/<script/i.test(out));
  assert.ok(out.includes("<strong>bold</strong>"));
  assert.ok(out.includes("<code>code</code>"));
  assert.ok(out.includes("<li>item</li>"));
});

test("payloads inside code fences stay inert", () => {
  const out = mdSafe("```\n<b onclick=x>hi</b>\n```");
  assert.ok(out.includes("<pre><code>"));
  assert.ok(out.includes("&lt;b onclick=x&gt;"));
});

test("payloads inside list items stay inert", () => {
  assert.ok(!/<img/i.test(mdSafe("- <img src=x onerror=alert(1)>")));
});

test("every tag the renderer emits is whitelisted and attribute-free", () => {
  // The structural guarantee, checked directly: parse every tag out of the
  // output and assert the tag name is one of the seven the whitelist can
  // produce, and that it carries no attributes at all. If that holds, no
  // href, src or on* handler can exist regardless of the input.
  const ALLOWED = new Set(["p", "ul", "li", "code", "pre", "strong", "/p", "/ul", "/li", "/code", "/pre", "/strong"]);
  const payloads = [
    '[link](javascript:alert(1)) <a href="x">y</a> ![i](x)',
    '<img src=x onerror=alert(1)>',
    '**<a href="evil">bold link</a>**',
    '`<script src=//evil>`',
    '- <iframe srcdoc="<script>x</script>">',
    '```\n<svg onload=alert(1)>\n```',
    'javascript:alert(1)',
    '<p onclick="x">already a tag</p>'
  ];
  for (const raw of payloads) {
    const out = mdSafe(raw);
    for (const [, tag] of out.matchAll(/<([^>]*)>/g)) {
      assert.ok(ALLOWED.has(tag), `unexpected tag "<${tag}>" from payload: ${raw}`);
    }
  }
});

test("unterminated markdown does not break the renderer", () => {
  assert.equal(typeof mdSafe("**bold and `code"), "string");
  assert.equal(typeof mdSafe("```\nunclosed fence"), "string");
});

test("handles null and huge input", () => {
  assert.equal(mdSafe(null), "");
  assert.ok(mdSafe("x".repeat(50000)).length > 0);
});
