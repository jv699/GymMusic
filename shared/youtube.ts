/** YouTube link parsing, shared so the browser and the Worker agree on what counts as a link. */

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function isVideoId(text: string): boolean {
  return VIDEO_ID.test(text);
}

/**
 * Extract a video ID from a pasted YouTube link or a bare 11-character ID.
 * Playlist, timestamp and tracking parameters are ignored. Returns null if it isn't a YouTube video.
 */
export function parseVideoInput(input: string): string | null {
  const text = input.trim();
  if (isVideoId(text)) return text;
  if (/\s/.test(text)) return null;

  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let id: string | null | undefined;
  if (host === "youtu.be") {
    id = url.pathname.split("/")[1];
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") {
      id = url.searchParams.get("v");
    } else {
      id = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1];
    }
  }
  return id && isVideoId(id) ? id : null;
}
