import { DurableObject } from "cloudflare:workers";
import type {
  JoinResponse,
  Member,
  NowPlaying,
  QueueItem,
  RoomSnapshot,
  ServerMessage,
} from "../shared/protocol";
import { PING, PONG, WS_PROTOCOL } from "../shared/protocol";
import { isVideoId } from "../shared/youtube";
import { ConfigError, issueToken, normalizeName, requireSecrets, secretEquals } from "./auth";
import { CONFIG } from "./config";
import { parseClientMessage } from "./messages";
import { duplicateReason, type FinishedItem } from "./queue";
import { lookupVideo } from "./youtube";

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

      -- Upcoming songs in play order (seq). Items are stored as JSON QueueItem.
      CREATE TABLE IF NOT EXISTS queue (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        video_id TEXT NOT NULL,
        data TEXT NOT NULL
      );

      -- Finished songs, newest last; trimmed to CONFIG.historyLength. Used for the duplicate rule.
      CREATE TABLE IF NOT EXISTS history (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        video_id TEXT NOT NULL,
        finished_at INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS history_video ON history (video_id, finished_at);

      -- Small single values (now playing, host) as JSON.
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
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
    const info = ws.deserializeAttachment() as SocketInfo | null;
    const msg = typeof message === "string" ? parseClientMessage(message) : null;
    if (!info || !msg) {
      this.send(ws, { type: "notice", message: "The app sent something the server didn't understand. Try reloading." });
      return;
    }
    const reply = (ok: boolean, text: string) =>
      this.send(ws, { type: "result", requestId: msg.requestId, ok, message: text });

    switch (msg.type) {
      case "add":
        return this.addSong(info, msg.videoId, reply);
      case "remove":
        return this.removeSong(info, msg.itemId, reply);
    }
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

  // ---- Queue ---------------------------------------------------------------

  private async addSong(who: SocketInfo, videoId: string, reply: Reply): Promise<void> {
    if (!isVideoId(videoId)) return reply(false, "That isn't a YouTube video link.");

    // Check before the lookup to save quota, and again after: other adds may have
    // landed while we were waiting on YouTube.
    const early = this.duplicateCheck(videoId);
    if (early) return reply(false, early);

    const result = await lookupVideo(this.env.YOUTUBE_API_KEY, videoId);
    if (!result.ok) return reply(false, result.reason);

    const late = this.duplicateCheck(videoId);
    if (late) return reply(false, late);

    const item: QueueItem = {
      id: crypto.randomUUID(),
      ...result.video,
      addedBy: { sessionId: who.sessionId, name: who.name },
      addedAt: Date.now(),
    };
    this.ctx.storage.sql.exec(
      "INSERT INTO queue (id, video_id, data) VALUES (?, ?, ?)",
      item.id,
      item.videoId,
      JSON.stringify(item),
    );
    // Starting playback when a Host is connected arrives in step 4.
    this.broadcastSnapshot();
    reply(true, `Added “${item.title}”.`);
  }

  private removeSong(who: SocketInfo, itemId: string, reply: Reply): void {
    const item = this.queueItem(itemId);
    if (!item) return reply(false, "That song is no longer in the queue.");
    if (item.addedBy.sessionId !== who.sessionId && this.hostSessionId() !== who.sessionId) {
      return reply(false, "You can only remove songs you added.");
    }
    this.ctx.storage.sql.exec("DELETE FROM queue WHERE id = ?", itemId);
    this.broadcastSnapshot();
    reply(true, `Removed “${item.title}”.`);
  }

  private duplicateCheck(videoId: string): string | null {
    return duplicateReason(
      videoId,
      {
        nowPlaying: this.nowPlaying()?.item ?? null,
        queue: this.queue(),
        lastFinished: this.lastFinished(videoId),
      },
      Date.now(),
    );
  }

  // ---- Storage reads -----------------------------------------------------

  private queue(): QueueItem[] {
    return this.ctx.storage.sql
      .exec<{ data: string }>("SELECT data FROM queue ORDER BY seq")
      .toArray()
      .map((row) => JSON.parse(row.data) as QueueItem);
  }

  private queueItem(itemId: string): QueueItem | null {
    const rows = this.ctx.storage.sql.exec<{ data: string }>("SELECT data FROM queue WHERE id = ?", itemId).toArray();
    return rows[0] ? (JSON.parse(rows[0].data) as QueueItem) : null;
  }

  private lastFinished(videoId: string): FinishedItem | null {
    const rows = this.ctx.storage.sql
      .exec<{ data: string; finished_at: number }>(
        "SELECT data, finished_at FROM history WHERE video_id = ? ORDER BY finished_at DESC LIMIT 1",
        videoId,
      )
      .toArray();
    return rows[0] ? { item: JSON.parse(rows[0].data) as QueueItem, finishedAt: rows[0].finished_at } : null;
  }

  private nowPlaying(): NowPlaying | null {
    return this.getMeta<NowPlaying>("nowPlaying");
  }

  private hostSessionId(): string | null {
    return this.getMeta<string>("hostSessionId");
  }

  private getMeta<T>(key: string): T | null {
    const rows = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray();
    return rows[0] ? (JSON.parse(rows[0].value) as T) : null;
  }

  // ---- State broadcast ---------------------------------------------------

  /** Open sockets, excluding one that is in the middle of closing. */
  private sockets(exclude?: WebSocket): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws !== exclude && ws.readyState === WebSocket.OPEN);
  }

  private members(exclude?: WebSocket): Member[] {
    const hostId = this.hostSessionId();
    const bySession = new Map<string, Member>();
    for (const ws of this.sockets(exclude)) {
      const info = ws.deserializeAttachment() as SocketInfo | null;
      if (info && !bySession.has(info.sessionId)) {
        bySession.set(info.sessionId, {
          sessionId: info.sessionId,
          name: info.name,
          isHost: info.sessionId === hostId,
        });
      }
    }
    return [...bySession.values()];
  }

  private snapshot(exclude?: WebSocket): RoomSnapshot {
    return { members: this.members(exclude), nowPlaying: this.nowPlaying(), queue: this.queue() };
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

type Reply = (ok: boolean, message: string) => void;
