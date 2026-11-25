import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientRequest, RequestResult, RoomSnapshot, ServerMessage } from "../shared/protocol";
import { CLOSE_UNAUTHORIZED, PING, PONG, WS_PROTOCOL } from "../shared/protocol";

export type ConnectionStatus = "connecting" | "open" | "reconnecting";

const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;

interface Pending {
  resolve: (result: RequestResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

let requestCounter = 0;
/** crypto.randomUUID needs HTTPS, which a phone on the local network won't have, so build IDs by hand. */
function nextRequestId(): string {
  requestCounter += 1;
  return `${Date.now().toString(36)}-${requestCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Keeps a WebSocket to the room open: reconnects with backoff, detects dead connections
 * with ping/pong (phones drop sockets silently), and reconnects right away when the page
 * becomes visible or the network comes back.
 *
 * Returns the latest room snapshot plus `request`, which sends an action and resolves
 * with the server's reply to that specific action.
 */
export function useRoom(token: string, onUnauthorized: () => void) {
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const socketRef = useRef<WebSocket | null>(null);
  const pendingRef = useRef(new Map<string, Pending>());

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    let stopped = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let pongTimer: ReturnType<typeof setTimeout> | undefined;
    const pending = pendingRef.current;

    const failPending = () => {
      for (const [id, p] of pending) {
        clearTimeout(p.timer);
        p.resolve({ ok: false, message: "Lost connection. Try again." });
        pending.delete(id);
      }
    };

    const stopKeepalive = () => {
      clearInterval(pingTimer);
      clearTimeout(pongTimer);
    };

    const ping = () => {
      const ws = socketRef.current;
      if (ws?.readyState !== WebSocket.OPEN) return;
      ws.send(PING);
      clearTimeout(pongTimer);
      pongTimer = setTimeout(() => abandon(), PONG_TIMEOUT_MS);
    };

    /** Drop the current socket without waiting for a close handshake that may never come. */
    const abandon = () => {
      const old = socketRef.current;
      socketRef.current = null;
      stopKeepalive();
      failPending();
      if (old) {
        old.onopen = old.onmessage = old.onclose = old.onerror = null;
        try {
          old.close();
        } catch {
          // ignore
        }
      }
      if (!stopped) scheduleReconnect();
    };

    const scheduleReconnect = () => {
      clearTimeout(retryTimer);
      setStatus("reconnecting");
      const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
      attempt += 1;
      retryTimer = setTimeout(connect, base * (0.5 + Math.random() * 0.5));
    };

    const handleMessage = (data: unknown) => {
      if (data === PONG) {
        clearTimeout(pongTimer);
        return;
      }
      let msg: ServerMessage;
      try {
        msg = JSON.parse(data as string);
      } catch {
        return;
      }
      switch (msg.type) {
        case "snapshot":
          setRoom(msg.room);
          break;
        case "notice":
          setNotice(msg.message);
          break;
        case "result": {
          const p = pending.get(msg.requestId);
          if (p) {
            clearTimeout(p.timer);
            pending.delete(msg.requestId);
            p.resolve({ ok: msg.ok, message: msg.message });
          }
          break;
        }
      }
    };

    const connect = () => {
      clearTimeout(retryTimer);
      const scheme = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${scheme}//${location.host}/api/ws`, [WS_PROTOCOL, token]);
      socketRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setStatus("open");
        stopKeepalive();
        pingTimer = setInterval(ping, PING_INTERVAL_MS);
      };
      ws.onmessage = (event) => handleMessage(event.data);
      ws.onclose = (event) => {
        if (socketRef.current !== ws) return;
        if (event.code === CLOSE_UNAUTHORIZED) {
          stopped = true;
          socketRef.current = null;
          stopKeepalive();
          failPending();
          onUnauthorizedRef.current();
          return;
        }
        abandon();
      };
    };

    const reconnectNow = () => {
      if (stopped) return;
      const ws = socketRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ping(); // verify it's still alive after sleep
      } else if (!ws || ws.readyState !== WebSocket.CONNECTING) {
        attempt = 0;
        connect();
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reconnectNow();
    };

    connect();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", reconnectNow);

    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", reconnectNow);
      abandon();
    };
  }, [token]);

  const request = useCallback((message: ClientRequest): Promise<RequestResult> => {
    const ws = socketRef.current;
    if (ws?.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ ok: false, message: "Not connected yet. Try again in a moment." });
    }
    const requestId = nextRequestId();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingRef.current.delete(requestId);
        resolve({ ok: false, message: "The server didn't answer. Try again." });
      }, REQUEST_TIMEOUT_MS);
      pendingRef.current.set(requestId, { resolve, timer });
      ws.send(JSON.stringify({ ...message, requestId }));
    });
  }, []);

  return { status, room, notice, dismissNotice: () => setNotice(null), request };
}
