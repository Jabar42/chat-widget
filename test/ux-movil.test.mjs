import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** UX audit (dic-2026): keyboard on phones, waiting feedback, long replies, links. Banco: scripts/banco/ux.mjs */
const bundle = readFileSync(new URL("../dist/ChatWidget.mjs", import.meta.url), "utf8");
const mod = await import("../dist/ChatWidget.mjs");

test("on phones the panel follows the visual viewport, so the keyboard never covers the input", () => {
  assert.ok(bundle.includes("visualViewport"), "visualViewport tracking missing");
  assert.match(bundle, /height: var\(--chat-vv-height, 100dvh\)/);
  assert.match(bundle, /top: var\(--chat-vv-top, 0px\)/);
});

test("the phone input is 16px (iOS zooms below) and respects the home-indicator safe area", () => {
  assert.match(bundle, /\.chat-input \{ font-size: 16px !important; \}/);
  assert.ok(bundle.includes("env(safe-area-inset-bottom)"));
});

test("the textarea is never disabled while waiting: that closed the phone keyboard after each send", () => {
  const i = bundle.indexOf('"aria-label": "Mensaje"');
  const props = bundle.slice(bundle.lastIndexOf("jsx", i), i + 200);
  assert.ok(!/disabled: loading/.test(props), "textarea must stay enabled");
});

test("bare URLs become short clickable links; javascript: never does", () => {
  const html = mod.renderMarkdown("Reserva aquí: https://varsana.com/pasadias/pasadia-basico.");
  assert.match(html, /<a href="https:\/\/varsana\.com\/pasadias\/pasadia-basico" target="_blank" rel="noopener noreferrer">varsana\.com\/pasadias\/pasadia-basico<\/a>\./);
  assert.ok(!mod.renderMarkdown("javascript:alert(1)").includes("<a"));
  const md = mod.renderMarkdown("[Ver](https://varsana.com/x)");
  assert.equal((md.match(/<a /g) || []).length, 1, "a markdown link must not be linkified twice");
});

test("the expand button is hidden on phones (the panel is already full screen)", () => {
  assert.ok(bundle.includes("chat-expand-btn"));
  assert.match(bundle, /\.chat-expand-btn \{ display: none !important; \}/);
});

test("no voseo left in visible strings", () => {
  for (const w of ["Verificá", "intentá", "Completá", "Escribile"]) assert.ok(!bundle.includes(w), w);
});

test("a message typed while the socket is not open is queued and sent on open, not lost", () => {
  assert.ok(bundle.includes("outbox.current.push(frame)"), "message must be queued when not connected");
  assert.match(bundle, /const queued = outbox\.current\.splice\(0\)/);
});

test("on touch screens the launcher steps aside while the visitor types in a field of the page", () => {
  assert.ok(bundle.includes("pageTyping"), "launcher must hide while a page field has focus");
  assert.match(bundle, /closest\(".chat-window, .chat-window-out, .chat-launcher"\)/);
});
