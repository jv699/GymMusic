import { DurableObject } from "cloudflare:workers";

/**
 * The single room. Owns all state and is the source of truth.
 * Uses the WebSocket Hibernation API so idle connections cost nothing.
 */
export class Room extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket", { status: 426 });
      }
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: "hello", connected: this.ctx.getWebSockets().length }));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/api/health") {
      const pings = ((await this.ctx.storage.get<number>("pings")) ?? 0) + 1;
      await this.ctx.storage.put("pings", pings);
      return Response.json({ ok: true, pings });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // Placeholder until the real protocol lands in step 2.
    ws.send(typeof message === "string" ? message : "binary not supported");
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    ws.close(code, reason);
  }
}
