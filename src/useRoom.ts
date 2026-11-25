import { useEffect, useRef, useState } from "react";
import type { RoomSnapshot, ServerMessage } from "../shared/protocol";
import { CLOSE_UNAUTHORIZED, PING, PONG, WS_PROTOCOL } from "../shared/protocol";

export type ConnectionStatus = "connecting" | "open" | "reconnecting";

const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 15_000;

/**
 * Keeps a WebSocket to the room open: reconnects with backoff, detects dead connections
 * with ping/pong (phones drop sockets silently), and reconnects right away when the page
 * becomes visible or the network comes back.
 */
export function useRoom(token: string, onUnauthorized: () => void) {
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const onUnauthorizedRef = useRef(onUnauthorized);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let pongTimer: ReturnType<typeof setTimeout> | undefined;

    const stopKeepalive = () => {
      clearInterval(pingTimer);
      clearTimeout(pongTimer);
    };

    const ping = () => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      socket.send(PING);
      clearTimeout(pongTimer);
      pongTimer = setTimeout(() => abandon(), PONG_TIMEOUT_MS);
    };

    /** Drop the current socket without waiting for a close handshake that may never come. */
    const abandon = () => {
      const old = socket;
      socket = null;
      stopKeepalive();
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

    const connect = () => {
      clearTimeout(retryTimer);
      const scheme = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${scheme}//${location.host}/api/ws`, [WS_PROTOCOL, token]);
      socket = ws;

      ws.onopen = () => {
        attempt = 0;
        setStatus("open");
        stopKeepalive();
        pingTimer = setInterval(ping, PING_INTERVAL_MS);
      };

      ws.onmessage = (event) => {
        if (event.data === PONG) {
          clearTimeout(pongTimer);
          return;
        }
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }
        if (msg.type === "snapshot") setRoom(msg.room);
        else if (msg.type === "notice") setNotice(msg.message);
      };

      ws.onclose = (event) => {
        if (socket !== ws) return;
        if (event.code === CLOSE_UNAUTHORIZED) {
          stopped = true;
          socket = null;
          stopKeepalive();
          onUnauthorizedRef.current();
          return;
        }
        abandon();
      };
    };

    const reconnectNow = () => {
      if (stopped) return;
      if (socket?.readyState === WebSocket.OPEN) {
        ping(); // verify it's still alive after sleep
      } else if (!socket || socket.readyState !== WebSocket.CONNECTING) {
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

  return { status, room, notice, dismissNotice: () => setNotice(null) };
}
