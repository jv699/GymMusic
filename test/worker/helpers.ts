/** Test helpers: join, open sockets, wait for room state. Runs inside the Workers runtime. */
import { exports } from "cloudflare:workers";
import type { ClientMessage, RequestResult, RoomSnapshot, ServerMessage } from "../../shared/protocol";

export const PASSWORD = "test-password";
export const PIN = "4321";
const ORIGIN = "https://gym.test";

export interface Joined {
  token: string;
  sessionId: string;
  name: string;
}

export function api(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(ORIGIN + path, init);
}

export async function join(name: string, password = PASSWORD): Promise<Joined> {
  const res = await api("/api/join", { method: "POST", body: JSON.stringify({ name, password }) });
  const body = (await res.json()) as Joined & { ok: boolean; error?: string };
  if (!body.ok) throw new Error(`join failed: ${body.error}`);
  return body;
}

export function search(token: string, q: string) {
  return api(`/api/search?q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${token}` } });
}

export async function fakeYouTubeCalls(): Promise<{ videos: number; search: number }> {
  return (await fetch("https://fake.test/__calls")).json();
}

export async function resetFakeYouTube(): Promise<void> {
  await fetch("https://fake.test/__reset", { method: "POST" });
}

const open: Client[] = [];

/** Close every socket opened by the current test. */
export function closeAll(): void {
  for (const c of open.splice(0)) c.close();
}

/** Poll until `check` passes or time runs out. */
export async function eventually(check: () => boolean, what: string, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

let counter = 0;

export class Client {
  room: RoomSnapshot | null = null;
  player = false;
  notices: string[] = [];
  removed: string | null = null;
  closeCode: number | null = null;
  private results = new Map<string, (r: RequestResult) => void>();

  private constructor(private ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      if (event.data === "pong") return;
      const msg = JSON.parse(event.data as string) as ServerMessage;
      if (msg.type === "snapshot") {
        this.room = msg.room;
        this.player = msg.player;
      } else if (msg.type === "result") {
        this.results.get(msg.requestId)?.({ ok: msg.ok, message: msg.message });
      } else if (msg.type === "notice") {
        this.notices.push(msg.message);
      } else if (msg.type === "removed") {
        this.removed = msg.message;
      }
    });
    ws.addEventListener("close", (event) => {
      this.closeCode = event.code;
    });
  }

  /** Open a socket with a token; resolves once the first snapshot (or a close) arrives. */
  static async connect(token: string): Promise<Client> {
    const res = await api("/api/ws", { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `gymmusic, ${token}` } });
    const ws = res.webSocket;
    if (!ws) throw new Error(`no websocket (status ${res.status})`);
    ws.accept();
    const client = new Client(ws);
    open.push(client);
    await eventually(() => client.room !== null || client.closeCode !== null, "first snapshot");
    return client;
  }

  static async joinAndConnect(name: string): Promise<{ user: Joined; client: Client }> {
    const user = await join(name);
    return { user, client: await Client.connect(user.token) };
  }

  get snap(): RoomSnapshot {
    if (!this.room) throw new Error("no snapshot yet");
    return this.room;
  }

  /** Send an action and wait for the server's reply. */
  request(message: Omit<ClientMessage, "requestId"> & Record<string, unknown>): Promise<RequestResult> {
    const requestId = `t${++counter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply to ${message.type}`)), 3000);
      this.results.set(requestId, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      this.ws.send(JSON.stringify({ ...message, requestId }));
    });
  }

  /** Send without waiting for a reply (player events). */
  fire(message: Omit<ClientMessage, "requestId"> & Record<string, unknown>): void {
    this.ws.send(JSON.stringify({ ...message, requestId: `f${++counter}` }));
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  waitFor(check: (room: RoomSnapshot, client: Client) => boolean, what: string): Promise<void> {
    return eventually(() => this.room !== null && check(this.room, this), what);
  }

  close(): void {
    try {
      this.ws.close(1000);
    } catch {
      // already closed
    }
  }
}
