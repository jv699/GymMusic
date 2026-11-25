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

export interface RoomSnapshot {
  members: Member[];
}

export type ServerMessage =
  | { type: "snapshot"; room: RoomSnapshot }
  | { type: "notice"; message: string };

export interface JoinRequest {
  name: string;
  password: string;
}

export type JoinResponse =
  | { ok: true; token: string; sessionId: string; name: string }
  | { ok: false; error: string };
