export { Room } from "./room";

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      // One permanent room: every request goes to the same Durable Object instance.
      const room = env.ROOM.get(env.ROOM.idFromName("gym"));
      return room.fetch(request);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
