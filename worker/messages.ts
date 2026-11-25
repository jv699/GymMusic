/** Validation for messages arriving from browsers over the WebSocket. */
import type { ClientMessage } from "../shared/protocol";

const MAX_MESSAGE_LENGTH = 2048;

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
  if (typeof m.requestId !== "string" || m.requestId.length === 0 || m.requestId.length > 64) return null;
  if (m.type === "add" && typeof m.videoId === "string") {
    return { type: "add", requestId: m.requestId, videoId: m.videoId };
  }
  if (m.type === "remove" && typeof m.itemId === "string") {
    return { type: "remove", requestId: m.requestId, itemId: m.itemId };
  }
  return null;
}
