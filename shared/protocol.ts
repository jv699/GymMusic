/** Types and constants shared by the Worker and the browser. Keep this file free of runtime-specific APIs. */

/** Subprotocol name offered alongside the session token in Sec-WebSocket-Protocol. */
export const WS_PROTOCOL = "gymmusic";

/** Close code sent when the token is missing or invalid (e.g. the room password changed). */
export const CLOSE_UNAUTHORIZED = 4001;

/** Close code sent when the Host removed this person. */
export const CLOSE_KICKED = 4002;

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
  /** When paused: whether the Host paused, or their phone locked / switched apps. */
  pauseReason?: "host" | "background";
}

export interface HostInfo {
  name: string;
  /** Whether the Host's player tab is connected right now. */
  connected: boolean;
}

export interface SkipVotes {
  /** Session IDs that voted to skip the current song. */
  voters: string[];
  needed: number;
}

export interface RoomSnapshot {
  members: Member[];
  host: HostInfo | null;
  nowPlaying: NowPlaying | null;
  skip: SkipVotes;
  queue: QueueItem[];
  /** Server clock when sent, so clients can correct for their own clock being off. */
  serverTime: number;
}

/** What the Host's YouTube player is doing, reported when its tab reconnects. */
export interface PlayerState {
  itemId: string;
  state: "playing" | "paused" | "ended";
  position: number;
}

/** "backgrounded": the Host's page was hidden (phone locked, switched apps); iOS stops playback. */
export type PlayerEventType = "playing" | "paused" | "backgrounded" | "ended" | "error";

/** Messages the browser sends. `requestId` lets the server reply to just that request. */
export type ClientMessage =
  | { type: "add"; requestId: string; videoId: string }
  | { type: "remove"; requestId: string; itemId: string }
  | { type: "claimHost"; requestId: string; pin: string }
  /** The Host's player tab reconnected; carries what its player is doing. */
  | { type: "resumeHost"; requestId: string; player: PlayerState | null }
  | { type: "releaseHost"; requestId: string }
  | { type: "kick"; requestId: string; sessionId: string }
  | { type: "voteSkip"; requestId: string }
  | { type: "unvoteSkip"; requestId: string }
  | { type: "hostSkip"; requestId: string }
  | { type: "hostPause"; requestId: string }
  | { type: "hostResume"; requestId: string }
  | {
      type: "playerEvent";
      requestId: string;
      itemId: string;
      event: PlayerEventType;
      position?: number;
      errorCode?: number;
    };

/** Distributive Omit so each union member keeps its own fields. */
export type ClientRequest = ClientMessage extends infer M ? (M extends ClientMessage ? Omit<M, "requestId"> : never) : never;

export interface RequestResult {
  ok: boolean;
  message: string;
}

export type ServerMessage =
  /** `player` is true only on the socket of the Host tab that should make sound. */
  | { type: "snapshot"; room: RoomSnapshot; player: boolean }
  | ({ type: "result"; requestId: string } & RequestResult)
  | { type: "notice"; message: string }
  /** This session was removed by the Host. Sent before closing, since a bare close frame can go undelivered. */
  | { type: "removed"; message: string };

export interface JoinRequest {
  name: string;
  password: string;
}

export type JoinResponse =
  | { ok: true; token: string; sessionId: string; name: string }
  | { ok: false; error: string };

export interface SearchResult {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
  thumbnailUrl: string;
}

export type SearchResponse =
  | { ok: true; results: SearchResult[] }
  | { ok: false; reason: "quota" | "rate" | "invalid" | "error" | "unauthorized"; message: string };
