/** Types and constants shared by the Worker and the browser. Keep this file free of runtime-specific APIs. */

/** Subprotocol name offered alongside the session token in Sec-WebSocket-Protocol. */
export const WS_PROTOCOL = "gymmusic";

/** Close code sent when the token is missing or invalid (e.g. the room password changed). */
export const CLOSE_UNAUTHORIZED = 4001;

/** Keepalive messages; the Room auto-responds without waking from hibernation. */
export const PING = "ping";
export const PONG = "pong";

export interface Member {
  sessionId: string;
  name: string;
  isHost: boolean;
}

export interface Person {
  sessionId: string;
  name: string;
}

export interface QueueItem {
  /** Unique per queue entry (the same video could be queued again later). */
  id: string;
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
  thumbnailUrl: string;
  addedBy: Person;
  addedAt: number;
}

export type PlaybackStatus = "playing" | "paused" | "waiting-for-host";

export interface NowPlaying {
  item: QueueItem;
  status: PlaybackStatus;
  /** When playing: the wall-clock time position 0 would have been, so progress = now - startedAt. */
  startedAt: number | null;
  /** When paused: the position in seconds. */
  pausedAtPosition: number;
}

export interface RoomSnapshot {
  members: Member[];
  nowPlaying: NowPlaying | null;
  queue: QueueItem[];
}

/** Messages the browser sends. `requestId` lets the server reply to just that request. */
export type ClientMessage =
  | { type: "add"; requestId: string; videoId: string }
  | { type: "remove"; requestId: string; itemId: string };

/** Distributive Omit so each union member keeps its own fields. */
export type ClientRequest = ClientMessage extends infer M ? (M extends ClientMessage ? Omit<M, "requestId"> : never) : never;

export interface RequestResult {
  ok: boolean;
  message: string;
}

export type ServerMessage =
  | { type: "snapshot"; room: RoomSnapshot }
  | ({ type: "result"; requestId: string } & RequestResult)
  | { type: "notice"; message: string };

export interface JoinRequest {
  name: string;
  password: string;
}

export type JoinResponse =
  | { ok: true; token: string; sessionId: string; name: string }
  | { ok: false; error: string };
