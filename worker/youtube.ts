/** YouTube Data API calls. Every add is validated here; titles/durations from clients are never trusted. */

export interface VideoInfo {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number;
  thumbnailUrl: string;
}

export type LookupResult = { ok: true; video: VideoInfo } | { ok: false; reason: string; quota?: boolean };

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

type ApiResult<T> = { ok: true; data: T } | { ok: false; quota: boolean };

/** GET a YouTube Data API endpoint. Distinguishes "daily quota used up" from other failures. */
async function callApi<T>(apiKey: string, endpoint: string, params: Record<string, string>): Promise<ApiResult<T>> {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("key", apiKey);
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    return { ok: false, quota: false };
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { errors?: { reason?: string }[] } } | null;
    const reason = body?.error?.errors?.[0]?.reason;
    console.warn(`${endpoint} failed`, res.status, reason);
    return { ok: false, quota: reason === "quotaExceeded" || reason === "dailyLimitExceeded" };
  }
  return { ok: true, data: (await res.json()) as T };
}

const QUOTA_MESSAGE = "YouTube's daily limit is used up. Try again tomorrow.";

/** Fetch and check one video (1 quota unit). */
export async function lookupVideo(apiKey: string | undefined, videoId: string): Promise<LookupResult> {
  if (!apiKey) return { ok: false, reason: "The server has no YouTube API key yet." };
  const res = await callApi<{ items?: ApiVideo[] }>(apiKey, "videos", { part: "snippet,contentDetails,status", id: videoId });
  if (!res.ok) {
    return res.quota
      ? { ok: false, reason: QUOTA_MESSAGE, quota: true }
      : { ok: false, reason: "YouTube lookup failed. Try again." };
  }
  return checkVideo(res.data.items?.find((i) => i.id === videoId));
}

export type SearchOutcome = { ok: true; results: VideoInfo[] } | { ok: false; quota: boolean };

/**
 * Search for embeddable videos (search.list, 100 units), then fetch details for the hits
 * (videos.list, 1 unit) to get durations and drop anything that can't be queued.
 */
export async function searchVideos(apiKey: string, query: string, maxResults: number): Promise<SearchOutcome> {
  const search = await callApi<{ items?: { id?: { videoId?: string } }[] }>(apiKey, "search", {
    part: "id",
    type: "video",
    videoEmbeddable: "true",
    maxResults: String(maxResults),
    q: query,
  });
  if (!search.ok) return search;
  const ids = (search.data.items ?? []).map((i) => i.id?.videoId).filter((id): id is string => !!id);
  if (ids.length === 0) return { ok: true, results: [] };

  const details = await callApi<{ items?: ApiVideo[] }>(apiKey, "videos", {
    part: "snippet,contentDetails,status",
    id: ids.join(","),
  });
  if (!details.ok) return details;
  const byId = new Map((details.data.items ?? []).map((v) => [v.id, v]));
  const results: VideoInfo[] = [];
  for (const id of ids) {
    const checked = checkVideo(byId.get(id));
    if (checked.ok) results.push(checked.video);
  }
  return { ok: true, results };
}
