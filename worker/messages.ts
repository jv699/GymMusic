/** Validation for messages arriving from browsers over the WebSocket. */
import type { ClientMessage, PlayerEventType, PlayerState } from "../shared/protocol";

const MAX_MESSAGE_LENGTH = 2048;
const PLAYER_EVENTS: readonly PlayerEventType[] = ["playing", "paused", "backgrounded", "ended", "error"];
const PLAYER_STATES: readonly PlayerState["state"][] = ["playing", "paused", "ended"];

const isPosition = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 86_400;

function parsePlayerState(v: unknown): PlayerState | null | undefined {
  if (v === null) return null;
  if (typeof v !== "object" || v === undefined) return undefined;
  const p = v as Record<string, unknown>;
  if (typeof p.itemId !== "string" || !PLAYER_STATES.includes(p.state as PlayerState["state"]) || !isPosition(p.position)) {
    return undefined;
  }
  return { itemId: p.itemId, state: p.state as PlayerState["state"], position: p.position };
}

/** Validate a message from a browser. Anything malformed becomes null. */
export function parseClientMessage(text: string): ClientMessage | null {
  if (text.length > MAX_MESSAGE_LENGTH) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  const requestId = m.requestId;
  if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 64) return null;

  switch (m.type) {
    case "add":
      return typeof m.videoId === "string" ? { type: "add", requestId, videoId: m.videoId } : null;
    case "remove":
      return typeof m.itemId === "string" ? { type: "remove", requestId, itemId: m.itemId } : null;
    case "kick":
      return typeof m.sessionId === "string" && m.sessionId.length <= 64
        ? { type: "kick", requestId, sessionId: m.sessionId }
        : null;
    case "claimHost":
      return typeof m.pin === "string" && m.pin.length <= 64 ? { type: "claimHost", requestId, pin: m.pin } : null;
    case "resumeHost": {
      const player = parsePlayerState(m.player ?? null);
      return player === undefined ? null : { type: "resumeHost", requestId, player };
    }
    case "releaseHost":
    case "voteSkip":
    case "unvoteSkip":
    case "hostSkip":
    case "hostPause":
    case "hostResume":
      return { type: m.type, requestId };
    case "playerEvent": {
      if (typeof m.itemId !== "string" || !PLAYER_EVENTS.includes(m.event as PlayerEventType)) return null;
      if (m.position !== undefined && !isPosition(m.position)) return null;
      if (m.errorCode !== undefined && typeof m.errorCode !== "number") return null;
      return {
        type: "playerEvent",
        requestId,
        itemId: m.itemId,
        event: m.event as PlayerEventType,
        ...(m.position !== undefined && { position: m.position }),
        ...(m.errorCode !== undefined && { errorCode: m.errorCode as number }),
      };
    }
    default:
      return null;
  }
}
