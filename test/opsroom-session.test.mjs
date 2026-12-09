import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Opsroom chatweb resumable session: `session` hands a token, the widget sends
 * `history` on every (re)connection and replaces the screen with the server's
 * copy, and `status: away` is announced once. Pinned on the built bundle.
 */
const bundle = readFileSync(new URL("../dist/ChatWidget.mjs", import.meta.url), "utf8");
const mod = await import("../dist/ChatWidget.mjs");

test("history frames become widget messages; the server copy is authoritative", () => {
  const out = mod.historyMessages({ type: "history", ok: true, messages: [
    { id: "1", role: "user", text: "¿Precio del pasadía?", at: 1000 },
    { id: "2", role: "assistant", text: "$35.000 COP", at: 2000 },
    { id: "3", role: "system", text: "ignorado" },
    { id: "4", role: "assistant", text: "   " },
  ] });
  assert.deepEqual(out.map((m) => [m.id, m.role, m.text, m.timestamp]), [
    ["srv-1", "user", "¿Precio del pasadía?", 1000],
    ["srv-2", "assistant", "$35.000 COP", 2000],
  ]);
});

test("a failed or empty history never wipes the conversation on screen", () => {
  for (const f of [{ type: "history", ok: false }, { type: "history", ok: true, messages: [] }, { type: "history", ok: true }, null]) {
    assert.equal(mod.historyMessages(f), null);
  }
});

test("the hook resumes the session on open and stores the token per tab", () => {
  assert.ok(bundle.includes('type: "history"'), "history request missing");
  assert.ok(bundle.includes("hermes-chat-token-"), "resume token key missing");
  assert.ok(!bundle.includes("localStorage"), "the token must stay in sessionStorage");
});

test("away is announced and the watchdog waits for unstreamed replies", () => {
  assert.ok(bundle.includes('"away"'), "away status not handled");
  assert.ok(mod.DEFAULT_AWAY_MESSAGE.length > 20);
  assert.ok(mod.STREAM_WATCHDOG_MS >= 60000, "Opsroom replies arrive whole: 30 s was too short");
});

test("the input placeholder uses neutral Spanish, not voseo", () => {
  assert.ok(!bundle.includes("Escribile"), "«Escribile» is Rioplatense voseo; use «Escríbele»");
});

test("keepalive beats Cloudflare's idle cut and the tab revives the socket on return", () => {
  assert.ok(mod.HEARTBEAT_MS < 100000, "heartbeat must be shorter than Cloudflare's ~100 s idle timeout");
  assert.ok(bundle.includes('{"type":"ping"}'), "ping frame missing");
  for (const ev of ['"visibilitychange"', '"online"', '"focus"']) assert.ok(bundle.includes(ev), `${ev} listener missing`);
});

test("token text is captured when the frame arrives, not when React runs the updater", () => {
  // Opsroom sends token+done in one packet; a lazy ref read inside setMessages saw the text
  // already reset by done and the reply vanished (Firefox). See scripts/banco.
  const i = bundle.indexOf('case "token"');
  const block = bundle.slice(i, bundle.indexOf('case "done"', i));
  assert.match(block, /const text = currentTextRef\.current/);
  const updater = block.slice(block.indexOf("setMessages("));
  assert.ok(!updater.includes("currentTextRef.current"), "the updater must not read currentTextRef");
});
