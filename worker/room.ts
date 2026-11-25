import { DurableObject } from "cloudflare:workers";
import type {
  ClientMessage,
  HostInfo,
  JoinResponse,
  Member,
  NowPlaying,
  PlayerState,
  QueueItem,
  RoomSnapshot,
  SearchResponse,
  ServerMessage,
  SkipVotes,
} from "../shared/protocol";
import { CLOSE_KICKED, PING, PONG, WS_PROTOCOL } from "../shared/protocol";
import { isVideoId } from "../shared/youtube";
import { ConfigError, issueToken, normalizeName, requireSecrets, secretEquals } from "./auth";
import { CONFIG } from "./config";
import { parseClientMessage } from "./messages";
import { duplicateReason, nextPacificMidnight, normalizeQuery, tallySkipVotes, type FinishedItem } from "./queue";
import { lookupVideo, searchVideos } from "./youtube";

/** Identity attached to each socket; survives hibernation via serializeAttachment. */
interface SocketInfo {
  sessionId: string;
  name: string;
  ip: string;
  /** True only for the one Host tab whose YouTube player makes sound. */
  player: boolean;
}

/** Who holds the Host role. Persisted, so the role survives the Host's tab reconnecting. */
interface HostRecord {
  sessionId: string;
  name: string;
}

/** Votes for one specific song, so they can't carry over to the next one. */
interface StoredSkipVotes {
  itemId: string;
  voters: string[];
}

/** Headers the Worker sets after verifying the token. Never trusted from the client directly. */
export const SESSION_HEADER = "X-GymMusic-Session";
export const NAME_HEADER = "X-GymMusic-Name";
export const IP_HEADER = "X-GymMusic-IP";

type Reply = (ok: boolean, message: string) => void;

const SEARCH_QUOTA_RESPONSE: SearchResponse = {
  ok: false,
  reason: "quota",
  message: "Search is used up for today. Paste a YouTube link instead.",
};

/**
 * The single room. Owns all state and is the source of truth.
 * Uses the WebSocket Hibernation API so idle connections cost nothing.
 *
 * Playback model: the server decides what's playing. The Host's player tab follows the
 * snapshot and reports what its YouTube player does (playing / paused / ended / error);
 * the server advances the queue in response. Every player event names the item it's
 * about, so late or duplicate events can't skip the wrong song.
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

      -- Search results by normalized query; reused for CONFIG.searchCacheTtlDays.
      CREATE TABLE IF NOT EXISTS search_cache (
        query TEXT PRIMARY KEY,
        results TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      -- Sessions the Host removed. Their tokens stay signed, so they're refused here.
      CREATE TABLE IF NOT EXISTS revoked_sessions (session_id TEXT PRIMARY KEY, at INTEGER NOT NULL);

      -- Uncached searches per session, for the per-person hourly limit.
      CREATE TABLE IF NOT EXISTS search_log (session_id TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS search_log_session ON search_log (session_id, at);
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

  // ---- Search ---------------------------------------------------------------

  /**
   * Search YouTube for songs. Each uncached search costs ~101 of the 10,000 daily quota
   * units, so results are cached, each person is rate-limited, and once YouTube reports
   * the quota used up no more calls are made until it resets at midnight Pacific.
   */
  async search(sessionId: string, rawQuery: unknown): Promise<SearchResponse> {
    if (this.isRevoked(sessionId)) {
      return { ok: false, reason: "unauthorized", message: "The Host removed you from the room." };
    }
    const query = typeof rawQuery === "string" ? normalizeQuery(rawQuery) : "";
    if (!query) return { ok: false, reason: "invalid", message: "Type something to search for." };
    if ([...query].length > CONFIG.searchMaxLength) {
      return { ok: false, reason: "invalid", message: "That search is too long." };
    }
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    const ttlMs = CONFIG.searchCacheTtlDays * 86_400_000;

    const cached = sql
      .exec<{ results: string }>("SELECT results FROM search_cache WHERE query = ? AND fetched_at > ?", query, now - ttlMs)
      .toArray()[0];
    if (cached) return { ok: true, results: JSON.parse(cached.results) };

    const quotaUntil = this.getMeta<number>("searchQuotaUntil");
    if (quotaUntil && now < quotaUntil) return SEARCH_QUOTA_RESPONSE;

    const apiKey = this.env.YOUTUBE_API_KEY;
    if (!apiKey) return { ok: false, reason: "error", message: "The server has no YouTube API key yet." };

    const hourAgo = now - 3_600_000;
    sql.exec("DELETE FROM search_log WHERE at < ?", hourAgo);
    const { n } = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM search_log WHERE session_id = ?", sessionId).one();
    if (n >= CONFIG.searchesPerSessionPerHour) {
      return {
        ok: false,
        reason: "rate",
        message: "You've searched a lot this hour. Paste a YouTube link instead, or try again later.",
      };
    }
    sql.exec("INSERT INTO search_log (session_id, at) VALUES (?, ?)", sessionId, now);

    const outcome = await searchVideos(apiKey, query, CONFIG.searchResults);
    if (!outcome.ok) {
      if (outcome.quota) {
        this.setMeta("searchQuotaUntil", nextPacificMidnight(now));
        return SEARCH_QUOTA_RESPONSE;
      }
      return { ok: false, reason: "error", message: "Search didn't work. Try again, or paste a link." };
    }
    sql.exec("DELETE FROM search_cache WHERE fetched_at < ?", now - ttlMs);
    sql.exec(
      "INSERT INTO search_cache (query, results, fetched_at) VALUES (?, ?, ?) " +
        "ON CONFLICT (query) DO UPDATE SET results = excluded.results, fetched_at = excluded.fetched_at",
      query,
      JSON.stringify(outcome.results),
      now,
    );
    return { ok: true, results: outcome.results };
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
    if (this.isRevoked(sessionId)) {
      // Complete the handshake, then close with a code the page understands.
      server.accept();
      server.close(CLOSE_KICKED, "Removed by the Host");
      return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": WS_PROTOCOL } });
    }
    const info: SocketInfo = {
      sessionId,
      name: decodeURIComponent(name),
      ip: request.headers.get(IP_HEADER) ?? "unknown",
      player: false,
    };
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
    const info = socketInfo(ws);
    const msg = typeof message === "string" ? parseClientMessage(message) : null;
    if (!info || !msg) {
      this.send(ws, { type: "notice", message: "The app sent something the server didn't understand. Try reloading." });
      return;
    }
    const reply: Reply = (ok, text) => this.send(ws, { type: "result", requestId: msg.requestId, ok, message: text });
    await this.handle(ws, info, msg, reply);
  }

  private async handle(ws: WebSocket, info: SocketInfo, msg: ClientMessage, reply: Reply): Promise<void> {
    switch (msg.type) {
      case "add":
        return this.addSong(info, msg.videoId, reply);
      case "remove":
        return this.removeSong(info, msg.itemId, reply);
      case "claimHost":
        return this.claimHost(ws, info, msg.pin, reply);
      case "resumeHost":
        return this.resumeHost(ws, info, msg.player, reply);
      case "releaseHost":
        return this.releaseHost(info, reply);
      case "voteSkip":
      case "unvoteSkip":
        return this.vote(info, msg.type === "voteSkip", reply);
      case "kick":
        return this.kick(info, msg.sessionId, reply);
      case "hostSkip":
      case "hostPause":
      case "hostResume":
        return this.hostControl(info, msg.type, reply);
      case "playerEvent":
        return this.playerEvent(info, msg);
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
    // If the Host's player tab went away, everyone should see that rather than a frozen progress bar.
    if (socketInfo(ws)?.player && !this.playerSocket(ws)) {
      const np = this.nowPlaying();
      if (np && np.status !== "waiting-for-host") {
        this.setNowPlaying({
          ...np,
          status: "waiting-for-host",
          startedAt: null,
          pausedAtPosition: position(np, Date.now()),
        });
      }
    }
    // Fewer people now: their votes go and the threshold drops, which may tip a skip.
    this.applySkipVotes(ws);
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
    if (!result.ok) {
      if (result.quota) this.setMeta("searchQuotaUntil", nextPacificMidnight(Date.now()));
      return reply(false, result.reason);
    }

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
    // Nothing playing and a Host is ready: start it right away.
    if (!this.nowPlaying() && this.playerSocket()) this.startNext();
    this.broadcastSnapshot();
    reply(true, `Added “${item.title}”.`);
  }

  private removeSong(who: SocketInfo, itemId: string, reply: Reply): void {
    const item = this.queueItem(itemId);
    if (!item) return reply(false, "That song is no longer in the queue.");
    if (item.addedBy.sessionId !== who.sessionId && this.host()?.sessionId !== who.sessionId) {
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

  // ---- Vote to skip ----------------------------------------------------------

  private vote(who: SocketInfo, add: boolean, reply: Reply): void {
    const np = this.nowPlaying();
    if (!np) return reply(false, "Nothing is playing.");
    const voters = new Set(this.storedVoters(np.item.id));
    if (add) voters.add(who.sessionId);
    else voters.delete(who.sessionId);
    this.setMeta<StoredSkipVotes>("skipVotes", { itemId: np.item.id, voters: [...voters] });
    const skipped = this.applySkipVotes();
    this.broadcastSnapshot();
    reply(true, skipped ? `Skipped “${np.item.title}”.` : add ? "Voted to skip." : "Vote removed.");
  }

  /** Drop votes from people who left; skip if the threshold is met. Returns whether it skipped. */
  private applySkipVotes(...exclude: WebSocket[]): boolean {
    const np = this.nowPlaying();
    if (!np) return false;
    const stored = this.storedVoters(np.item.id);
    if (stored.length === 0) return false;
    const tally = tallySkipVotes(stored, this.connectedSessions(...exclude));
    if (tally.skip) {
      this.advance();
      this.broadcastNotice(`Skipped “${np.item.title}” by vote.`, ...exclude);
      return true;
    }
    if (tally.voters.length !== stored.length) {
      this.setMeta<StoredSkipVotes>("skipVotes", { itemId: np.item.id, voters: tally.voters });
    }
    return false;
  }

  private storedVoters(itemId: string): string[] {
    const stored = this.getMeta<StoredSkipVotes>("skipVotes");
    return stored?.itemId === itemId ? stored.voters : [];
  }

  private skipState(...exclude: WebSocket[]): SkipVotes {
    const np = this.nowPlaying();
    const tally = tallySkipVotes(np ? this.storedVoters(np.item.id) : [], this.connectedSessions(...exclude));
    return { voters: tally.voters, needed: tally.needed };
  }

  // ---- Removing people -------------------------------------------------------

  /**
   * Host removes someone: their saved login stops working, their open pages are sent back
   * to the join screen, and their queued songs are dropped. They can rejoin only with the
   * room password (changing the password is the way to keep someone out for good).
   */
  private kick(who: SocketInfo, targetId: string, reply: Reply): void {
    if (this.host()?.sessionId !== who.sessionId) return reply(false, "Only the Host can remove people.");
    if (targetId === who.sessionId) return reply(false, "You can't remove yourself. Use Stop hosting instead.");

    const sockets = this.ctx.getWebSockets(targetId);
    const name = sockets.map(socketInfo).find((i) => i)?.name ?? "That person";
    const sql = this.ctx.storage.sql;
    sql.exec("INSERT OR IGNORE INTO revoked_sessions (session_id, at) VALUES (?, ?)", targetId, Date.now());
    const removed = this.queue().filter((item) => item.addedBy.sessionId === targetId);
    for (const item of removed) sql.exec("DELETE FROM queue WHERE id = ?", item.id);

    for (const ws of sockets) {
      // Say so in a message first: a server-initiated close on an idle hibernated socket
      // isn't reliably delivered, but messages are.
      this.send(ws, { type: "removed", message: "The Host removed you from the room." });
      try {
        ws.close(CLOSE_KICKED, "Removed by the Host");
      } catch {
        // already closed
      }
    }
    // Our close handler may not run promptly for sockets we close ourselves, so tidy up now.
    const exclude = new Set(sockets);
    const np = this.nowPlaying();
    if (np) {
      const voters = this.storedVoters(np.item.id).filter((v) => v !== targetId);
      this.setMeta<StoredSkipVotes>("skipVotes", { itemId: np.item.id, voters });
    }
    this.applySkipVotes(...exclude);
    this.broadcastSnapshot(...exclude);
    const songs = removed.length ? ` and their ${removed.length === 1 ? "song" : `${removed.length} songs`}` : "";
    reply(true, `Removed ${name}${songs}.`);
  }

  private isRevoked(sessionId: string): boolean {
    return this.ctx.storage.sql
      .exec("SELECT 1 FROM revoked_sessions WHERE session_id = ?", sessionId)
      .toArray().length > 0;
  }

  // ---- Host role -----------------------------------------------------------

  private async claimHost(ws: WebSocket, who: SocketInfo, pin: string, reply: Reply): Promise<void> {
    const hostPin = this.env.HOST_PIN;
    if (!hostPin) return reply(false, "Hosting isn't set up on the server yet.");
    if (this.isRateLimited(who.ip)) return reply(false, "Too many wrong attempts. Try again in a few minutes.");
    if (!(await secretEquals(pin, hostPin))) {
      this.recordAuthFailure(who.ip);
      return reply(false, "Wrong PIN.");
    }
    if (ws.readyState !== WebSocket.OPEN) return;

    const previous = this.host();
    this.setMeta<HostRecord>("host", { sessionId: who.sessionId, name: who.name });
    this.makePlayer(ws);
    if (previous && previous.sessionId !== who.sessionId) {
      for (const s of this.ctx.getWebSockets(previous.sessionId)) {
        this.send(s, { type: "notice", message: `${who.name} took over as Host.` });
      }
    }
    this.reconcilePlayback(null);
    this.broadcastSnapshot();
    reply(true, "You're the Host.");
  }

  /** The Host's player tab reconnected (no PIN needed: the role belongs to their session). */
  private resumeHost(ws: WebSocket, who: SocketInfo, player: PlayerState | null, reply: Reply): void {
    const host = this.host();
    if (host?.sessionId !== who.sessionId) {
      return reply(false, host ? `${host.name} is the Host now.` : "You're no longer the Host.");
    }
    this.makePlayer(ws);
    this.reconcilePlayback(player);
    this.broadcastSnapshot();
    reply(true, "Reconnected as Host.");
  }

  private releaseHost(who: SocketInfo, reply: Reply): void {
    if (this.host()?.sessionId !== who.sessionId) return reply(false, "You aren't the Host.");
    this.setMeta("host", null);
    this.makePlayer(null);
    const np = this.nowPlaying();
    if (np) {
      this.setNowPlaying({ ...np, status: "waiting-for-host", startedAt: null, pausedAtPosition: position(np, Date.now()) });
    }
    this.broadcastSnapshot();
    reply(true, "You stopped hosting.");
  }

  private hostControl(who: SocketInfo, action: "hostSkip" | "hostPause" | "hostResume", reply: Reply): void {
    if (this.host()?.sessionId !== who.sessionId) return reply(false, "Only the Host can do that.");
    const np = this.nowPlaying();
    if (!np) return reply(false, "Nothing is playing.");
    const now = Date.now();

    if (action === "hostSkip") {
      this.advance();
      this.broadcastSnapshot();
      return reply(true, `Skipped “${np.item.title}”.`);
    }
    if (action === "hostPause" && np.status === "playing") {
      this.setNowPlaying({ ...np, status: "paused", startedAt: null, pausedAtPosition: position(np, now), pauseReason: "host" });
    } else if (action === "hostResume" && np.status === "paused") {
      // startedAt is refined when the player reports it's actually playing.
      this.setNowPlaying({ ...np, status: "playing", startedAt: now - np.pausedAtPosition * 1000 });
    }
    this.broadcastSnapshot();
    reply(true, action === "hostPause" ? "Paused." : "Resumed.");
  }

  /** Reports from the Host's YouTube player. Only the player tab counts, and only for the current item. */
  private playerEvent(who: SocketInfo, msg: Extract<ClientMessage, { type: "playerEvent" }>): void {
    if (!who.player) return;
    const np = this.nowPlaying();
    if (!np || np.item.id !== msg.itemId) return; // stale or duplicate event
    const now = Date.now();

    switch (msg.event) {
      case "playing":
        this.setNowPlaying({ ...np, status: "playing", startedAt: now - (msg.position ?? 0) * 1000 });
        break;
      case "paused":
      case "backgrounded":
        this.setNowPlaying({
          ...np,
          status: "paused",
          startedAt: null,
          pausedAtPosition: msg.position ?? position(np, now),
          pauseReason: msg.event === "backgrounded" ? "background" : "host",
        });
        break;
      case "ended":
        this.advance();
        break;
      case "error":
        console.warn("Player error", msg.errorCode, np.item.videoId);
        this.broadcastNotice(`Couldn't play “${np.item.title}”, so it was skipped.`);
        this.advance();
        break;
    }
    this.broadcastSnapshot();
  }

  /** Make `ws` the only player socket (or none). */
  private makePlayer(ws: WebSocket | null): void {
    for (const s of this.ctx.getWebSockets()) {
      const info = socketInfo(s);
      if (info && info.player !== (s === ws)) s.serializeAttachment({ ...info, player: s === ws });
    }
  }

  /**
   * A player tab just took charge. If it reports it's mid-song on the current item (it
   * kept playing through a network blip), trust its position; otherwise start the current
   * song from the beginning, or start the next one if nothing is playing.
   */
  private reconcilePlayback(player: PlayerState | null): void {
    const np = this.nowPlaying();
    if (!np) {
      this.startNext();
      return;
    }
    const now = Date.now();
    if (player && player.itemId === np.item.id) {
      if (player.state === "ended") {
        this.advance();
      } else if (player.state === "playing") {
        this.setNowPlaying({ ...np, status: "playing", startedAt: now - player.position * 1000 });
      } else {
        this.setNowPlaying({ ...np, status: "paused", startedAt: null, pausedAtPosition: player.position });
      }
      return;
    }
    this.setNowPlaying({ ...np, status: "playing", startedAt: null, pausedAtPosition: 0 });
  }

  // ---- Playback --------------------------------------------------------------

  /** Move the current song to history and start the next one. */
  private advance(): void {
    const current = this.nowPlaying();
    if (current) {
      const sql = this.ctx.storage.sql;
      sql.exec(
        "INSERT INTO history (video_id, finished_at, data) VALUES (?, ?, ?)",
        current.item.videoId,
        Date.now(),
        JSON.stringify(current.item),
      );
      sql.exec(
        "DELETE FROM history WHERE seq NOT IN (SELECT seq FROM history ORDER BY seq DESC LIMIT ?)",
        CONFIG.historyLength,
      );
    }
    this.startNext();
  }

  /** Pop the head of the queue into now-playing (or clear it if the queue is empty). */
  private startNext(): void {
    this.setMeta("skipVotes", null);
    const row = this.ctx.storage.sql
      .exec<{ id: string; data: string }>("SELECT id, data FROM queue ORDER BY seq LIMIT 1")
      .toArray()[0];
    if (!row) {
      this.setNowPlaying(null);
      return;
    }
    this.ctx.storage.sql.exec("DELETE FROM queue WHERE id = ?", row.id);
    this.setNowPlaying({
      item: JSON.parse(row.data) as QueueItem,
      status: this.playerSocket() ? "playing" : "waiting-for-host",
      startedAt: null, // set when the player reports it's actually playing
      pausedAtPosition: 0,
    });
  }

  // ---- Storage ---------------------------------------------------------------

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

  private setNowPlaying(value: NowPlaying | null): void {
    if (value && value.status !== "paused") {
      const { pauseReason: _drop, ...rest } = value;
      value = rest;
    }
    this.setMeta("nowPlaying", value);
  }

  private host(): HostRecord | null {
    return this.getMeta<HostRecord>("host");
  }

  private getMeta<T>(key: string): T | null {
    const rows = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray();
    return rows[0] ? (JSON.parse(rows[0].value) as T) : null;
  }

  private setMeta<T>(key: string, value: T | null): void {
    if (value === null) {
      this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = ?", key);
    } else {
      this.ctx.storage.sql.exec(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        key,
        JSON.stringify(value),
      );
    }
  }

  // ---- State broadcast ---------------------------------------------------

  /** Open sockets, excluding one that is in the middle of closing. */
  private sockets(...exclude: WebSocket[]): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => !exclude.includes(ws) && ws.readyState === WebSocket.OPEN);
  }

  private playerSocket(...exclude: WebSocket[]): WebSocket | null {
    return this.sockets(...exclude).find((ws) => socketInfo(ws)?.player) ?? null;
  }

  private connectedSessions(...exclude: WebSocket[]): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.sockets(...exclude)) {
      const info = socketInfo(ws);
      if (info) ids.add(info.sessionId);
    }
    return ids;
  }

  private members(...exclude: WebSocket[]): Member[] {
    const hostId = this.host()?.sessionId;
    const bySession = new Map<string, Member>();
    for (const ws of this.sockets(...exclude)) {
      const info = socketInfo(ws);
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

  private snapshot(...exclude: WebSocket[]): RoomSnapshot {
    const host = this.host();
    const hostInfo: HostInfo | null = host ? { name: host.name, connected: !!this.playerSocket(...exclude) } : null;
    return {
      members: this.members(...exclude),
      host: hostInfo,
      nowPlaying: this.nowPlaying(),
      skip: this.skipState(...exclude),
      queue: this.queue(),
      serverTime: Date.now(),
    };
  }

  /** The state is small, so every change sends the full snapshot to everyone. */
  private broadcastSnapshot(...exclude: WebSocket[]): void {
    const room = this.snapshot(...exclude);
    const forListener = JSON.stringify({ type: "snapshot", room, player: false } satisfies ServerMessage);
    const forPlayer = JSON.stringify({ type: "snapshot", room, player: true } satisfies ServerMessage);
    for (const ws of this.sockets(...exclude)) {
      try {
        ws.send(socketInfo(ws)?.player ? forPlayer : forListener);
      } catch {
        // Socket died between the check and the send; its close handler will clean up.
      }
    }
  }

  private broadcastNotice(message: string, ...exclude: WebSocket[]): void {
    for (const ws of this.sockets(...exclude)) this.send(ws, { type: "notice", message });
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // ignore
    }
  }
}

function socketInfo(ws: WebSocket): SocketInfo | null {
  return ws.deserializeAttachment() as SocketInfo | null;
}

/** Current playback position in seconds. */
function position(np: NowPlaying, now: number): number {
  if (np.status === "playing" && np.startedAt !== null) {
    return Math.min(np.item.durationSec, Math.max(0, (now - np.startedAt) / 1000));
  }
  return np.pausedAtPosition;
}
