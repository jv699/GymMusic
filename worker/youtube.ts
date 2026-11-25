/** YouTube Data API calls. Every add is validated here; titles/durations from clients are never trusted. */

export interface VideoInfo {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
  thumbnailUrl: string;
}

export type LookupResult = { ok: true; video: VideoInfo } | { ok: false; reason: string };

/** Parse ISO 8601 durations like PT3M34S, PT1H2M, P1DT2H. Returns 0 for P0D (live) or anything unparseable. */
export function parseIsoDuration(text: string): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(text);
  if (!m) return 0;
  const [, d = "0", h = "0", min = "0", s = "0"] = m;
  return Number(d) * 86400 + Number(h) * 3600 + Number(min) * 60 + Number(s);
}

interface ApiVideo {
  id: string;
  snippet: {
    title: string;
    channelTitle: string;
    liveBroadcastContent: string;
    thumbnails: Record<string, { url: string } | undefined>;
  };
  contentDetails: { duration: string; contentRating?: { ytRating?: string } };
  status: { embeddable: boolean; privacyStatus: string; uploadStatus?: string };
}

/** Turn an API item into VideoInfo, or explain why it can't be queued. Exported for tests. */
export function checkVideo(item: ApiVideo | undefined): LookupResult {
  if (!item) return { ok: false, reason: "That video doesn't exist or is private." };
  if (item.status.privacyStatus === "private") return { ok: false, reason: "That video is private." };
  if (!item.status.embeddable) {
    return { ok: false, reason: "That video's owner doesn't allow it to play outside YouTube." };
  }
  if (item.snippet.liveBroadcastContent !== "none") {
    return { ok: false, reason: "Live streams and premieres can't be queued." };
  }
  if (item.contentDetails.contentRating?.ytRating === "ytAgeRestricted") {
    return { ok: false, reason: "Age-restricted videos can't play in the embedded player." };
  }
  const durationSec = parseIsoDuration(item.contentDetails.duration);
  if (durationSec <= 0) return { ok: false, reason: "Couldn't read that video's length." };
  const thumbs = item.snippet.thumbnails;
  return {
    ok: true,
    video: {
      videoId: item.id,
      title: item.snippet.title,
      channel: item.snippet.channelTitle,
      durationSec,
      thumbnailUrl: (thumbs.medium ?? thumbs.high ?? thumbs.default)?.url ?? `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`,
    },
  };
}

export async function lookupVideo(apiKey: string | undefined, videoId: string): Promise<LookupResult> {
  if (!apiKey) return { ok: false, reason: "The server has no YouTube API key yet." };
  const url = new URL("https://www.googleapis.com/youtube/v3/videos");
  url.searchParams.set("part", "snippet,contentDetails,status");
  url.searchParams.set("id", videoId);
  url.searchParams.set("key", apiKey);

  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    return { ok: false, reason: "Couldn't reach YouTube. Try again." };
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { errors?: { reason?: string }[] } } | null;
    const reason = body?.error?.errors?.[0]?.reason;
    console.warn("videos.list failed", res.status, reason);
    if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
      return { ok: false, reason: "YouTube's daily limit is used up. Try again tomorrow." };
    }
    return { ok: false, reason: "YouTube lookup failed. Try again." };
  }
  const data = (await res.json()) as { items?: ApiVideo[] };
  return checkVideo(data.items?.find((i) => i.id === videoId));
}
