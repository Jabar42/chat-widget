/**
 * useHermesChat — WebSocket hook for Hermes Agent.
 *
 * Replaces useAgent() + useAgentChat() from @cloudflare/ai-chat + agents/react
 * with a direct WebSocket connection to the Hermes WebChat plugin.
 *
 * Beyond plain text it understands the plugin's rich frames: `card` (project
 * card), `form` (lead form), `action` (a button) and `event` (a page-measurable
 * event the widget re-emits as a CustomEvent). Any unknown frame type is
 * ignored, so the hook stays forward compatible with a newer server.
 *
 * Opsroom's chatweb plugin adds a resumable session: on the first message it
 * sends `{type:"session", sessionId, token}`; on every (re)connection the hook
 * sends `{type:"history", sessionId, token}` back and the server answers
 * `{type:"history", ok, messages}` — so a reply that landed while the page was
 * reloading or navigating is not lost. `{type:"status", status:"away"}` means
 * the team was told and will answer later. Hermes servers never send these
 * frames; nothing changes for them.
 */

import { useRef, useState, useCallback, useEffect } from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A button on a project card: opens `url`, or sends `send` as a user message. */
export interface CardAction {
  label: string;
  url?: string;
  send?: string;
}

/** A project card rendered inside the conversation. */
export interface CardData {
  id: string;
  title: string;
  subtitle?: string;
  image?: string;
  text?: string;
  actions?: CardAction[];
}

/** A single field of a lead form. */
export interface FormField {
  name: string;
  label: string;
  type: "text" | "tel" | "email" | "hidden";
  required?: boolean;
  value?: string;
}

/** A lead form rendered inside the conversation. */
export interface FormData {
  id: string;
  title?: string;
  fields: FormField[];
  submit?: string;
}

/** An action button pushed by the agent (e.g. a WhatsApp hand-off). */
export interface ActionData {
  kind: string;
  label: string;
  url: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: number;
  /** Present when the message is a rich widget rather than plain text. */
  kind?: "card" | "form" | "action";
  card?: CardData;
  form?: FormData;
  action?: ActionData;
  /** A lead form is marked submitted so it cannot be sent twice. */
  submitted?: boolean;
}

type Status = "idle" | "connecting" | "streaming" | "disconnected";

export interface FrameStatus {
  type: "status";
  status: string;
}

export interface FrameToken {
  type: "token";
  text: string;
}

export interface FrameDone {
  type: "done";
  messageId?: string;
}

export interface FrameError {
  type: "error";
  text: string;
}

export interface FrameCard {
  type: "card";
  card: CardData;
}

export interface FrameForm {
  type: "form";
  form: FormData;
}

export interface FrameAction {
  type: "action";
  kind: string;
  label: string;
  url: string;
}

export interface FrameSession {
  type: "session";
  sessionId: string;
  token: string;
}

export interface HistoryEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** epoch ms */
  at?: number;
}

export interface FrameHistory {
  type: "history";
  ok: boolean;
  messages?: HistoryEntry[];
}

export interface FrameEvent {
  type: "event";
  name: string;
  data?: Record<string, unknown>;
}

export type Frame =
  | FrameStatus
  | FrameToken
  | FrameDone
  | FrameError
  | FrameCard
  | FrameForm
  | FrameAction
  | FrameEvent
  | FrameSession
  | FrameHistory;

export interface UseHermesChatOptions {
  /** WebSocket URL, e.g. "ws://vps-tp3.com:8765" or "wss://chat.tp3studio.com" */
  hermesUrl: string;
  /** Optional session ID. Auto-generated with a 30-min sessionStorage TTL if omitted. */
  sessionId?: string;
  /** Unique agent/session namespace for the sessionStorage keys */
  sessionNamespace?: string;
  /** Shown once when the server says the team will answer later (`status: away`). */
  awayMessage?: string;
}

/**
 * Keepalive. Cloudflare (proxy and tunnels) drops a WebSocket after ~100 s
 * without traffic; Opsroom and Hermes both answer {"type":"ping"} with a pong.
 */
export const HEARTBEAT_MS = 25_000;

/** Replies are not always streamed (Opsroom sends the whole answer at once). */
export const STREAM_WATCHDOG_MS = 90_000;
export const DEFAULT_AWAY_MESSAGE =
  "Gracias por escribir. Le pasamos tu mensaje al equipo y te responderán aquí mismo en cuanto puedan.";

/**
 * The server's copy of the conversation (Opsroom `history` frame) as widget
 * messages, or null when it cannot replace what is on screen. The server is
 * authoritative: it has the replies that arrived while the page was away.
 */
export function historyMessages(frame: FrameHistory): Message[] | null {
  if (!frame || frame.ok !== true || !Array.isArray(frame.messages) || !frame.messages.length) return null;
  const out: Message[] = [];
  for (const m of frame.messages) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.text !== "string" || !m.text.trim()) continue;
    out.push({ id: `srv-${String(m.id)}`, role: m.role, text: m.text, timestamp: Number.isFinite(m.at) ? Number(m.at) : Date.now() });
  }
  return out.length ? out : null;
}

export interface UseHermesChatReturn {
  messages: Message[];
  status: Status;
  sendMessage: (text: string) => void;
  /** Submit a lead form filled inside the chat; marks the form as sent. */
  sendFormSubmit: (formId: string, values: Record<string, string>) => void;
  /** Forgets the visible history and starts a new session with the agent. */
  clearHistory: () => void;
}

// ---------------------------------------------------------------------------
// Session ID persistence (30-minute TTL, survives reloads and in-tab
// navigation). sessionStorage on purpose: the conversation can carry a name
// and a phone number, so neither it nor its id may outlive the tab.
// ---------------------------------------------------------------------------

function createSessionId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function storeSessionId(namespace: string, id: string): void {
  try {
    const key = `hermes-chat-session-${namespace}`;
    sessionStorage.setItem(key, id);
    sessionStorage.setItem(`${key}-ts`, String(Date.now()));
  } catch {
    // storage unavailable — the id lives in memory for this mount only
  }
}

/** Resume token Opsroom hands out with `session`; tied to the session id it came with. */
function tokenKey(namespace: string): string {
  return `hermes-chat-token-${namespace}`;
}
function storeResumeToken(namespace: string, sessionId: string, token: string): void {
  try {
    sessionStorage.setItem(tokenKey(namespace), JSON.stringify({ sessionId, token }));
  } catch {
    // storage unavailable — no resume after a reload, nothing else breaks
  }
}
function loadResumeToken(namespace: string, sessionId: string): string | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(tokenKey(namespace)) || "null");
    return v && v.sessionId === sessionId && typeof v.token === "string" ? v.token : null;
  } catch {
    return null;
  }
}
function clearResumeToken(namespace: string): void {
  try {
    sessionStorage.removeItem(tokenKey(namespace));
  } catch {
    // ignore
  }
}

function getOrCreateSessionId(namespace: string): string {
  if (typeof window === "undefined") return "ssr";
  const key = `hermes-chat-session-${namespace}`;
  const tsKey = `${key}-ts`;
  const TTL = 30 * 60 * 1000; // 30 minutes
  try {
    const stored = sessionStorage.getItem(key);
    const storedTs = sessionStorage.getItem(tsKey);
    const now = Date.now();
    if (stored && storedTs && now - Number(storedTs) < TTL) {
      sessionStorage.setItem(tsKey, String(now)); // bump
      return stored;
    }
  } catch {
    // fall through: new id
  }
  const id = createSessionId();
  storeSessionId(namespace, id);
  return id;
}

// ---------------------------------------------------------------------------
// Message history persistence (same 30-min TTL as the session id, so the
// history survives page navigation — Astro remounts the widget on every
// route — but is discarded once the session expires).
// ---------------------------------------------------------------------------

const HISTORY_TTL = 30 * 60 * 1000; // must match session TTL

function loadHistory(namespace: string): Message[] {
  if (typeof window === "undefined") return [];
  try {
    const key = `hermes-chat-history-${namespace}`;
    const tsKey = `${key}-ts`;
    const stored = sessionStorage.getItem(key);
    const storedTs = sessionStorage.getItem(tsKey);
    const now = Date.now();
    if (stored && storedTs && now - Number(storedTs) < HISTORY_TTL) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) return parsed as Message[];
    }
    return [];
  } catch {
    return [];
  }
}

function saveHistory(namespace: string, messages: Message[]): void {
  if (typeof window === "undefined") return;
  try {
    const key = `hermes-chat-history-${namespace}`;
    sessionStorage.setItem(key, JSON.stringify(messages));
    sessionStorage.setItem(`${key}-ts`, String(Date.now()));
  } catch {
    // Storage full / unavailable — history is best-effort
  }
}

function clearStoredHistory(namespace: string): void {
  if (typeof window === "undefined") return;
  try {
    const key = `hermes-chat-history-${namespace}`;
    sessionStorage.removeItem(key);
    sessionStorage.removeItem(`${key}-ts`);
  } catch {
    // ignore
  }
}

let widgetSeq = 0;
function widgetId(prefix: string): string {
  widgetSeq += 1;
  return `${prefix}-${Date.now()}-${widgetSeq}`;
}

/**
 * Drop the empty assistant placeholder created by `sendMessage` when a rich
 * frame arrives, so a card/form/action does not leave a blank bubble behind.
 * The text of a later `token` then opens a fresh message (the placeholder is
 * gone, so the id check in the token branch simply misses).
 */
function dropEmptyAssistant(prev: Message[]): Message[] {
  const last = prev[prev.length - 1];
  if (last && last.role === "assistant" && !last.kind && !last.text.trim()) {
    return prev.slice(0, -1);
  }
  return prev;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useHermesChat(
  options: UseHermesChatOptions
): UseHermesChatReturn {
  const { hermesUrl, sessionId: externalSessionId, sessionNamespace } = options;
  const awayMessage = options.awayMessage ?? DEFAULT_AWAY_MESSAGE;
  const namespace = sessionNamespace || "default";

  const [messages, setMessages] = useState<Message[]>(() =>
    loadHistory(namespace)
  );
  const [status, setStatus] = useState<Status>("idle");

  // SSR guard: skip hook logic during server-side rendering
  const isSSR = typeof window === "undefined";
  if (isSSR) {
    return {
      messages,
      status,
      sendMessage: () => {},
      sendFormSubmit: () => {},
      clearHistory: () => {},
    };
  }

  const wsRef = useRef<WebSocket | null>(null);
  const sessionIdRef = useRef<string>(
    externalSessionId || getOrCreateSessionId(namespace)
  );
  // Accumulates streaming tokens for the current assistant message
  const currentTextRef = useRef<string>("");
  const currentMsgIdRef = useRef<string>("");
  const reconnectAttempt = useRef<number>(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const awayShown = useRef<boolean>(false);
  const heartbeat = useRef<ReturnType<typeof setInterval> | null>(null);
  // The current turn: open from sendMessage until the reply's done. Used to
  // tell Opsroom's receipt ack (an empty `done` that arrives first) from the
  // end of a reply, and to skip it after `away`.
  const turnOpen = useRef<boolean>(false);
  // Frames typed while the socket was not open (page just loaded, reconnecting
  // after a network blip). They go out as soon as it opens; before, the text
  // was cleared from the input and silently lost.
  const outbox = useRef<string[]>([]);
  const turnFrames = useRef<number>(0);
  const awayThisTurn = useRef<boolean>(false);

  // ---- WebSocket message handler ----
  const handleFrame = useCallback((frame: Frame) => {
    if (turnOpen.current && frame.type !== "session") turnFrames.current += 1;
    switch (frame.type) {
      case "token": {
        currentTextRef.current += frame.text;
        if (streamTimeout.current) {
          clearTimeout(streamTimeout.current);
          streamTimeout.current = null;
        }
        // Capture the text and the target message NOW. The setMessages updater
        // runs later (React may defer it to the next render): reading the refs
        // there sees whatever the following frame left in them. Opsroom sends
        // `token` and `done` in the same packet, so a lazy read found the text
        // already reset by `done`, created an empty bubble and `done` dropped
        // it — the reply only showed up after a reload (Firefox defers; Chrome
        // usually computes the update eagerly).
        const text = currentTextRef.current;
        let msgId = currentMsgIdRef.current;
        if (!msgId) {
          // A "done" already closed the previous segment (an interim commentary
          // before a tool call, or Opsroom's receipt ack): open a new message
          // instead of silently dropping the token.
          msgId = widgetId("assistant");
          currentMsgIdRef.current = msgId;
        }
        setMessages((prev) => {
          const i = prev.findIndex((m) => m.id === msgId);
          if (i >= 0) {
            const copy = [...prev];
            copy[i] = { ...copy[i], text };
            return copy;
          }
          return [...prev, { id: msgId, role: "assistant", text, timestamp: Date.now() }];
        });
        break;
      }

      case "done": {
        // Opsroom acknowledges receipt with an empty `done` before the agent
        // starts. Treating it as the end of the turn hid the typing dots for
        // the ~3 s until `typing` arrived: keep waiting instead (watchdog on).
        const receipt =
          turnOpen.current && turnFrames.current === 1 && !frame.messageId &&
          !currentTextRef.current && !awayThisTurn.current;
        currentTextRef.current = "";
        currentMsgIdRef.current = "";
        if (streamTimeout.current) {
          clearTimeout(streamTimeout.current);
          streamTimeout.current = null;
        }
        if (receipt) {
          streamTimeout.current = setTimeout(() => {
            turnOpen.current = false;
            setMessages(dropEmptyAssistant);
            setStatus((s) => (s === "streaming" ? "idle" : s));
          }, STREAM_WATCHDOG_MS);
          break;
        }
        turnOpen.current = false;
        setMessages(dropEmptyAssistant);
        setStatus("idle");
        break;
      }

      case "status":
        if (frame.status === "typing") {
          setStatus("streaming");
          // Streaming watchdog: if the server goes silent mid-stream (no
          // token/done ever arrives), drop back to idle so the input is not
          // disabled forever on the typing indicator.
          if (streamTimeout.current) clearTimeout(streamTimeout.current);
          streamTimeout.current = setTimeout(() => {
            setMessages(dropEmptyAssistant);
            setStatus((s) => (s === "streaming" ? "idle" : s));
          }, STREAM_WATCHDOG_MS);
        } else if (frame.status === "away") {
          // Nobody can answer right now: the team got the message. Say so once.
          if (streamTimeout.current) {
            clearTimeout(streamTimeout.current);
            streamTimeout.current = null;
          }
          awayThisTurn.current = true;
          turnOpen.current = false;
          if (!awayShown.current && awayMessage) {
            awayShown.current = true;
            setMessages((prev) => [
              ...dropEmptyAssistant(prev),
              { id: widgetId("away"), role: "assistant", text: awayMessage, timestamp: Date.now() },
            ]);
          } else {
            setMessages(dropEmptyAssistant);
          }
          setStatus("idle");
        }
        break;

      case "session":
        if (frame.sessionId === sessionIdRef.current && typeof frame.token === "string") {
          storeResumeToken(namespace, frame.sessionId, frame.token);
        }
        break;

      case "history": {
        const restored = historyMessages(frame);
        if (restored) {
          const last = restored[restored.length - 1];
          // Still waiting for the reply to the last question: keep the typing
          // indicator; otherwise the conversation is settled.
          if (last.role === "assistant") {
            turnOpen.current = false;
            currentTextRef.current = "";
            currentMsgIdRef.current = "";
            if (streamTimeout.current) {
              clearTimeout(streamTimeout.current);
              streamTimeout.current = null;
            }
            setStatus("idle");
          }
          setMessages(restored);
        }
        break;
      }

      case "card":
        setMessages((prev) => [
          ...dropEmptyAssistant(prev),
          {
            id: widgetId("card"),
            role: "assistant",
            text: "",
            timestamp: Date.now(),
            kind: "card",
            card: frame.card,
          },
        ]);
        break;

      case "form":
        setMessages((prev) => [
          ...dropEmptyAssistant(prev),
          {
            id: widgetId("form"),
            role: "assistant",
            text: "",
            timestamp: Date.now(),
            kind: "form",
            form: frame.form,
          },
        ]);
        break;

      case "action":
        setMessages((prev) => [
          ...dropEmptyAssistant(prev),
          {
            id: widgetId("action"),
            role: "assistant",
            text: "",
            timestamp: Date.now(),
            kind: "action",
            action: { kind: frame.kind, label: frame.label, url: frame.url },
          },
        ]);
        break;

      case "event":
        // The widget never draws events: it re-emits them to the page so the
        // site's own analytics (GA4, Meta Pixel) can measure the conversion.
        try {
          window.dispatchEvent(
            new CustomEvent(`chat:${frame.name}`, { detail: frame.data ?? {} })
          );
        } catch {
          // CustomEvent unsupported — ignore
        }
        break;

      case "error":
        turnOpen.current = false;
        if (streamTimeout.current) {
          clearTimeout(streamTimeout.current);
          streamTimeout.current = null;
        }
        setMessages((prev) => [
          ...dropEmptyAssistant(prev),
          {
            id: `error-${Date.now()}`,
            role: "assistant",
            text: `⚠️ Error: ${frame.text}`,
            timestamp: Date.now(),
          },
        ]);
        setStatus("idle");
        break;

      default:
        // Unknown frame type: ignore, stay forward compatible.
        break;
    }
  }, [namespace, awayMessage]);

  // ---- Connect WebSocket ----
  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return;

    // a queued message keeps its typing indicator while we (re)connect
    setStatus((st) => (st === "streaming" ? st : "connecting"));
    // If the socket does not open within CONNECT_TIMEOUT_MS, drop out of
    // "connecting" so the UI does not stay stuck on the typing indicator
    // with a disabled input forever (e.g. wrong host, no server, offline).
    const connectTimer = setTimeout(() => {
      setStatus((s) => (s === "connecting" ? "idle" : s));
    }, 8000);

    // Ensure trailing slash and session path
    let url = hermesUrl.replace(/\/+$/, "");
    const ws = new WebSocket(url);

    ws.onopen = () => {
      clearTimeout(connectTimer);
      reconnectAttempt.current = 0;
      setStatus((st) => (st === "streaming" ? st : "idle"));
      if (heartbeat.current) clearInterval(heartbeat.current);
      heartbeat.current = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.send('{"type":"ping"}'); } catch { /* onclose reconnects */ }
        }
      }, HEARTBEAT_MS);
      // Opsroom: subscribe this socket to the session again and fetch what
      // arrived meanwhile. Only when the server handed us a token before.
      const token = loadResumeToken(namespace, sessionIdRef.current);
      if (token) {
        try {
          ws.send(JSON.stringify({ type: "history", sessionId: sessionIdRef.current, token }));
        } catch {
          // ignore: a fresh message re-subscribes the socket anyway
        }
      }
      const queued = outbox.current.splice(0);
      for (const f of queued) {
        try {
          ws.send(f);
        } catch {
          outbox.current.push(f);
        }
      }
    };

    ws.onmessage = (event: MessageEvent) => {
      try {
        const frame: Frame = JSON.parse(event.data);
        handleFrame(frame);
      } catch {
        // Ignore non-JSON messages
      }
    };

    ws.onclose = () => {
      wsRef.current = null;
      clearTimeout(connectTimer);
      if (heartbeat.current) {
        clearInterval(heartbeat.current);
        heartbeat.current = null;
      }
      // Auto-reconnect with backoff if not intentional
      if (reconnectAttempt.current < 5) {
        const delay = Math.min(1000 * 2 ** reconnectAttempt.current, 10000);
        reconnectAttempt.current += 1;
        reconnectTimer.current = setTimeout(() => connect(), delay);
      } else {
        // Give up: terminal state. The UI must not stay stuck on the
        // typing indicator with a disabled input — surface the failure.
        setStatus("disconnected");
      }
    };

    ws.onerror = () => {
      // onclose will fire after this
    };

    wsRef.current = ws;
  }, [hermesUrl, handleFrame, namespace]);

  // ---- Disconnect ----
  const disconnect = useCallback(() => {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
    if (streamTimeout.current) {
      clearTimeout(streamTimeout.current);
      streamTimeout.current = null;
    }
    if (heartbeat.current) {
      clearInterval(heartbeat.current);
      heartbeat.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onclose = null; // prevent reconnect
      wsRef.current.close();
      wsRef.current = null;
    }
    setStatus("idle");
  }, []);

  // ---- Lifecycle ----
  useEffect(() => {
    connect();
    return () => disconnect();
  }, [connect, disconnect]);

  // Back to the tab or back online: reconnect NOW instead of waiting for a
  // backoff timer (browsers throttle timers in background tabs to about one a
  // minute). On open the hook asks for the history, so a reply that arrived
  // while the socket was down shows up immediately.
  useEffect(() => {
    const revive = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const ws = wsRef.current;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
        reconnectTimer.current = null;
      }
      reconnectAttempt.current = 0;
      connect();
    };
    document.addEventListener("visibilitychange", revive);
    window.addEventListener("online", revive);
    window.addEventListener("focus", revive);
    return () => {
      document.removeEventListener("visibilitychange", revive);
      window.removeEventListener("online", revive);
      window.removeEventListener("focus", revive);
    };
  }, [connect]);

  // Persist history on every change so a page navigation (Astro remount)
  // restores the visible conversation for the same session.
  useEffect(() => {
    saveHistory(namespace, messages);
  }, [namespace, messages]);

  // ---- Send message ----
  const sendMessage = useCallback(
    (text: string) => {
      if (!text.trim()) return;
      const open = wsRef.current?.readyState === WebSocket.OPEN;

      const userMsg: Message = {
        id: `user-${Date.now()}`,
        role: "user",
        text: text.trim(),
        timestamp: Date.now(),
      };

      // Create a placeholder for the assistant reply
      const msgId = `assistant-${Date.now()}`;
      const assistantPlaceholder: Message = {
        id: msgId,
        role: "assistant",
        text: "",
        timestamp: Date.now(),
      };

      currentTextRef.current = "";
      currentMsgIdRef.current = msgId;
      turnOpen.current = true;
      turnFrames.current = 0;
      awayThisTurn.current = false;

      setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
      setStatus("streaming");

      const frame = JSON.stringify({
        type: "message",
        text: text.trim(),
        sessionId: sessionIdRef.current,
      });
      if (open && wsRef.current) {
        wsRef.current.send(frame);
      } else {
        // Not connected yet: show it, queue it and connect. The watchdog
        // releases the typing indicator if the socket never comes back.
        outbox.current.push(frame);
        if (streamTimeout.current) clearTimeout(streamTimeout.current);
        streamTimeout.current = setTimeout(() => {
          turnOpen.current = false;
          setMessages(dropEmptyAssistant);
          setStatus((s) => (s === "streaming" ? "idle" : s));
        }, STREAM_WATCHDOG_MS);
        if (reconnectTimer.current) {
          clearTimeout(reconnectTimer.current);
          reconnectTimer.current = null;
        }
        reconnectAttempt.current = 0;
        if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED || wsRef.current.readyState === WebSocket.CLOSING) connect();
      }
    },
    [connect]
  );

  // ---- Submit a lead form filled inside the chat ----
  const sendFormSubmit = useCallback(
    (formId: string, values: Record<string, string>) => {
      // Mark the form sent first: even if the socket is momentarily down the
      // visitor must not be able to send it twice.
      setMessages((prev) =>
        prev.map((m) =>
          m.kind === "form" && m.form?.id === formId
            ? { ...m, submitted: true }
            : m
        )
      );
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        connect();
        return;
      }
      wsRef.current.send(
        JSON.stringify({
          type: "form_submit",
          formId,
          sessionId: sessionIdRef.current,
          values,
        })
      );
    },
    [connect]
  );

  // ---- Clear history ----
  // Also rotates the session id (unless the host pinned one): a "new
  // conversation" must be new for the agent too, not just for the screen.
  const clearHistory = useCallback(() => {
    setMessages([]);
    currentTextRef.current = "";
    currentMsgIdRef.current = "";
    clearStoredHistory(namespace);
    clearResumeToken(namespace);
    awayShown.current = false;
    if (!externalSessionId) {
      const id = createSessionId();
      sessionIdRef.current = id;
      storeSessionId(namespace, id);
    }
  }, [namespace, externalSessionId]);

  return { messages, status, sendMessage, sendFormSubmit, clearHistory };
}
