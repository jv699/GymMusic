import { CLOSE_UNAUTHORIZED, WS_PROTOCOL } from "../shared/protocol";
import { ConfigError, verifyToken } from "./auth";
import { IP_HEADER, NAME_HEADER, SESSION_HEADER } from "./room";

export { Room } from "./room";

/** One permanent room: every request goes to the same Durable Object instance. */
function room(env: Env) {
  return env.ROOM.get(env.ROOM.idFromName("gym"));
}

/** Browsers can't set headers on WebSockets, so the token rides in Sec-WebSocket-Protocol. */
function tokenFromProtocols(request: Request): { token: string | null; offeredOurs: boolean } {
  const offered = (request.headers.get("Sec-WebSocket-Protocol") ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return {
    offeredOurs: offered.includes(WS_PROTOCOL),
    token: offered.find((p) => p !== WS_PROTOCOL) ?? null,
  };
}

/**
 * Accept then immediately close with CLOSE_UNAUTHORIZED. A plain 401 would look like a
 * network error to the browser; a close code tells the page to send the user back to Join.
 */
function rejectSocket(): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(CLOSE_UNAUTHORIZED, "Unauthorized");
  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: { "Sec-WebSocket-Protocol": WS_PROTOCOL },
  });
}

async function handleJoin(request: Request, env: Env): Promise<Response> {
  const text = await request.text();
  if (text.length > 4096) return Response.json({ ok: false, error: "Request too large." }, { status: 413 });
  let body: { name?: unknown; password?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const result = await room(env).join(body?.name, body?.password, ip);
  return Response.json(result.body, { status: result.status });
}

/** GET /api/search?q=… with `Authorization: Bearer <token>`. */
async function handleSearch(request: Request, env: Env): Promise<Response> {
  const auth = request.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const session = token ? await verifyToken(env, token) : null;
  if (!session) {
    return Response.json({ ok: false, reason: "unauthorized", message: "Please join again." }, { status: 401 });
  }
  const q = new URL(request.url).searchParams.get("q");
  const result = await room(env).search(session.sessionId, q);
  return Response.json(result, { status: !result.ok && result.reason === "unauthorized" ? 401 : 200 });
}

async function handleSocket(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Upgrade") !== "websocket") {
    return new Response("Expected WebSocket", { status: 426 });
  }
  const { token, offeredOurs } = tokenFromProtocols(request);
  if (!offeredOurs) return new Response("Unsupported protocol", { status: 400 });
  const session = token ? await verifyToken(env, token) : null;
  if (!session) return rejectSocket();

  const headers = new Headers(request.headers);
  headers.set(SESSION_HEADER, session.sessionId);
  headers.set(NAME_HEADER, encodeURIComponent(session.name));
  headers.set(IP_HEADER, request.headers.get("CF-Connecting-IP") ?? "unknown");
  return room(env).fetch(new Request(request.url, { headers }));
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/api/health") return Response.json({ ok: true });
      if (pathname === "/api/join" && request.method === "POST") return await handleJoin(request, env);
      if (pathname === "/api/ws") return await handleSocket(request, env);
      if (pathname === "/api/search" && request.method === "GET") return await handleSearch(request, env);
      return new Response("Not found", { status: 404 });
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(err.message);
        return Response.json({ ok: false, error: "Server is not configured yet." }, { status: 500 });
      }
      throw err;
    }
  },
} satisfies ExportedHandler<Env>;
