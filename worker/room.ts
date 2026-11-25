import { DurableObject } from "cloudflare:workers";
import type { JoinResponse, Member, RoomSnapshot, ServerMessage } from "../shared/protocol";
import { PING, PONG, WS_PROTOCOL } from "../shared/protocol";
import { ConfigError, issueToken, normalizeName, requireSecrets, secretEquals } from "./auth";
import { CONFIG } from "./config";

/** Identity attached to each socket; survives hibernation via serializeAttachment. */
interface SocketInfo {
  sessionId: string;
  name: string;
}

/** Headers the Worker sets after verifying the token. Never trusted from the client directly. */
export const SESSION_HEADER = "X-GymMusic-Session";
export const NAME_HEADER = "X-GymMusic-Name";

/**
 * The single room. Owns all state and is the source of truth.
 * Uses the WebSocket Hibernation API so idle connections cost nothing.
 */
export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS auth_failures (ip TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS auth_failures_ip ON auth_failures (ip, at);
    `);
    // Answer keepalive pings without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  // ---- Join -------------------------------------------------------------

  async join(rawName: unknown, password: unknown, ip: string): Promise<{ status: number; body: JoinResponse }> {
    let roomPassword: string;
    try {
      roomPassword = requireSecrets(this.env).password;
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      console.error(err.message);
      return { status: 500, body: { ok: false, error: "Server is not configured yet." } };
    }
    if (this.isRateLimited(ip)) {
      return { status: 429, body: { ok: false, error: "Too many wrong attempts. Try again in a few minutes." } };
    }
    const name = normalizeName(rawName);
    if (!name) {
      return { status: 400, body: { ok: false, error: `Enter a name (1–${CONFIG.nameMaxLength} characters).` } };
    }
    if (typeof password !== "string" || !(await secretEquals(password, roomPassword))) {
      this.recordAuthFailure(ip);
      return { status: 401, body: { ok: false, error: "Wrong password." } };
    }
    const sessionId = crypto.randomUUID();
    const token = await issueToken(this.env, { sessionId, name, issuedAt: Date.now() });
    return { status: 200, body: { ok: true, token, sessionId, name } };
  }

  private isRateLimited(ip: string): boolean {
    const since = Date.now() - CONFIG.authFailureWindowMinutes * 60_000;
    this.ctx.storage.sql.exec("DELETE FROM auth_failures WHERE at < ?", since);
    const row = this.ctx.storage.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM auth_failures WHERE ip = ?", ip)
      .one();
    return row.n >= CONFIG.authFailureLimit;
  }

  private recordAuthFailure(ip: string): void {
    this.ctx.storage.sql.exec("INSERT INTO auth_failures (ip, at) VALUES (?, ?)", ip, Date.now());
  }

  // ---- WebSocket ----------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    const sessionId = request.headers.get(SESSION_HEADER);
    const name = request.headers.get(NAME_HEADER);
    if (request.headers.get("Upgrade") !== "websocket" || !sessionId || name === null) {
      return new Response("Bad request", { status: 400 });
    }

    const { 0: client, 1: server } = new WebSocketPair();
    const info: SocketInfo = { sessionId, name: decodeURIComponent(name) };
    this.ctx.acceptWebSocket(server, [sessionId]);
    server.serializeAttachment(info);
    this.broadcastSnapshot();

    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": WS_PROTOCOL },
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // Client → server actions arrive in later steps (queue, host, skip).
    if (typeof message !== "string") return;
    this.send(ws, { type: "notice", message: "Not supported yet." });
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.handleGone(ws, code);
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.warn("WebSocket error", error);
    this.handleGone(ws, 1011);
  }

  private handleGone(ws: WebSocket, code: number): void {
    try {
      // 1005/1006 (no status / abnormal) are reserved and can't be sent back.
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
    this.broadcastSnapshot(ws);
  }

  // ---- State broadcast ---------------------------------------------------

  /** Open sockets, excluding one that is in the middle of closing. */
  private sockets(exclude?: WebSocket): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws !== exclude && ws.readyState === WebSocket.OPEN);
  }

  private members(exclude?: WebSocket): Member[] {
    const bySession = new Map<string, Member>();
    for (const ws of this.sockets(exclude)) {
      const info = ws.deserializeAttachment() as SocketInfo | null;
      if (info && !bySession.has(info.sessionId)) {
        bySession.set(info.sessionId, { sessionId: info.sessionId, name: info.name, isHost: false });
      }
    }
    return [...bySession.values()];
  }

  private snapshot(exclude?: WebSocket): RoomSnapshot {
    return { members: this.members(exclude) };
  }

  /** The state is small, so every change sends the full snapshot to everyone. */
  private broadcastSnapshot(exclude?: WebSocket): void {
    const text = JSON.stringify({ type: "snapshot", room: this.snapshot(exclude) } satisfies ServerMessage);
    for (const ws of this.sockets(exclude)) {
      try {
        ws.send(text);
      } catch {
        // Socket died between the check and the send; its close handler will clean up.
      }
    }
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // ignore
    }
  }
}
