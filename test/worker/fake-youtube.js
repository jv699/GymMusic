// A stand-in for the YouTube Data API, used as the outbound service for the Worker under test:
// every fetch() the Worker makes lands here. It's deterministic, and it counts calls so tests
// can check caching and quota handling. GET https://fake.test/__calls returns the counts;
// POST https://fake.test/__reset clears them.

const VIDEOS = {
  aaaaaaaaaa1: { title: "Song One", duration: "PT3M10S" },
  aaaaaaaaaa2: { title: "Song Two", duration: "PT4M" },
  aaaaaaaaaa3: { title: "Song Three", duration: "PT2M30S" },
  aaaaaaaaaa4: { title: "Song Four", duration: "PT5M" },
  aaaaaaaaaa5: { title: "Song Five", duration: "PT3M" },
  // Answers slowly, so two simultaneous adds really overlap while waiting on YouTube.
  slowsong001: { title: "Slow Song", duration: "PT3M", delayMs: 100 },
  notembedded: { title: "No Embeds", duration: "PT3M", embeddable: false },
  livestream1: { title: "Live Now", duration: "P0D", live: "live" },
};

let calls = { videos: 0, search: 0 };

const quotaError = () =>
  Response.json(
    { error: { code: 403, errors: [{ reason: "quotaExceeded", domain: "youtube.quota" }] } },
    { status: 403 },
  );

function videoItem(id) {
  const v = VIDEOS[id];
  if (!v) return null;
  return {
    id,
    snippet: {
      title: v.title,
      channelTitle: "Test Channel",
      liveBroadcastContent: v.live ?? "none",
      thumbnails: { medium: { url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } },
    },
    contentDetails: { duration: v.duration, contentRating: {} },
    status: { embeddable: v.embeddable ?? true, privacyStatus: "public" },
  };
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/__calls") return Response.json(calls);
    if (url.pathname === "/__reset") {
      calls = { videos: 0, search: 0 };
      return new Response("ok");
    }
    if (url.hostname !== "www.googleapis.com") return new Response("unexpected outbound request", { status: 599 });

    if (url.pathname === "/youtube/v3/videos") {
      calls.videos++;
      const ids = (url.searchParams.get("id") ?? "").split(",");
      if (ids.includes("quotaquota1")) return quotaError();
      const delay = Math.max(0, ...ids.map((id) => VIDEOS[id]?.delayMs ?? 0));
      if (delay) await new Promise((r) => setTimeout(r, delay));
      return Response.json({ items: ids.map(videoItem).filter(Boolean) });
    }
    if (url.pathname === "/youtube/v3/search") {
      calls.search++;
      const q = url.searchParams.get("q") ?? "";
      if (q.includes("quota")) return quotaError();
      if (q.includes("nothing")) return Response.json({ items: [] });
      // Includes one non-embeddable hit, which the Worker should filter out.
      const ids = ["aaaaaaaaaa1", "notembedded", "aaaaaaaaaa2", "aaaaaaaaaa3"];
      return Response.json({ items: ids.map((videoId) => ({ id: { kind: "youtube#video", videoId } })) });
    }
    return new Response("not found", { status: 404 });
  },
};
