import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ClientRequest, PlayerState, RequestResult, RoomSnapshot, ServerMessage } from "../shared/protocol";
import { CLOSE_KICKED, CLOSE_UNAUTHORIZED, PING, PONG, WS_PROTOCOL } from "../shared/protocol";
import { loadPlayerTab, savePlayerTab } from "./session";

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
 *
 * Also tracks whether this tab is the Host's player. The server says so in each snapshot;
 * the flag is kept in sessionStorage so that after a reconnect or reload this tab asks to
 * resume hosting, reporting what its player is doing via `playerStateRef`.
 */
export function useRoom(
  token: string,
  /** Called when the server won't let this session in any more; the message says why. */
  onUnauthorized: (message: string) => void,
  playerStateRef: RefObject<(() => PlayerState | null) | null>,
) {
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPlayerTab, setIsPlayerTab] = useState(loadPlayerTab);
  /** serverTime - localTime, so progress bars are right even if this phone's clock is off. */
  const [serverOffset, setServerOffset] = useState(0);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const socketRef = useRef<WebSocket | null>(null);
  const pendingRef = useRef(new Map<string, Pending>());
  const isPlayerTabRef = useRef(isPlayerTab);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  const setPlayerTab = useCallback((value: boolean) => {
    isPlayerTabRef.current = value;
    savePlayerTab(value);
    setIsPlayerTab(value);
  }, []);

  /** Send an action and wait for the server's reply to it. */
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

  /** Fire-and-forget (player events): no reply expected. Dropped if offline. */
  const send = useCallback((message: ClientRequest): void => {
    const ws = socketRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ ...message, requestId: nextRequestId() }));
  }, []);

  useEffect(() => {
    let stopped = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let pongTimer: ReturnType<typeof setTimeout> | undefined;
    /** Whether the server has confirmed this tab as the player on the current socket. */
    let playerConfirmed = false;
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

    /** The server won't take this session any more: stop for good and go back to Join. */
    const endSession = (message: string) => {
      if (stopped) return;
      stopped = true;
      const ws = socketRef.current;
      socketRef.current = null;
      stopKeepalive();
      failPending();
      if (ws) {
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      setPlayerTab(false);
      onUnauthorizedRef.current(message);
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
          setServerOffset(msg.room.serverTime - Date.now());
          if (msg.player) {
            playerConfirmed = true;
            if (!isPlayerTabRef.current) setPlayerTab(true);
          } else if (playerConfirmed) {
            // We were the player on this connection and now aren't: released or taken over.
            playerConfirmed = false;
            setPlayerTab(false);
          }
          break;
        case "notice":
          setNotice(msg.message);
          break;
        case "removed":
          endSession(msg.message);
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
        playerConfirmed = false;
        setStatus("open");
        stopKeepalive();
        pingTimer = setInterval(ping, PING_INTERVAL_MS);
        if (isPlayerTabRef.current) {
          void request({ type: "resumeHost", player: playerStateRef.current?.() ?? null }).then((res) => {
            if (!res.ok && socketRef.current === ws) {
              setPlayerTab(false);
              setNotice(res.message);
            }
          });
        }
      };
      ws.onmessage = (event) => handleMessage(event.data);
      ws.onclose = (event) => {
        if (socketRef.current !== ws) return;
        if (event.code === CLOSE_UNAUTHORIZED || event.code === CLOSE_KICKED) {
          endSession(
            event.code === CLOSE_KICKED
              ? "The Host removed you from the room."
              : "Your session ended (the room password may have changed). Please join again.",
          );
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
  }, [token, request, setPlayerTab, playerStateRef]);

  const dismissNotice = useCallback(() => setNotice(null), []);
  return { status, room, notice, dismissNotice, request, send, isPlayerTab, serverOffset };
}
