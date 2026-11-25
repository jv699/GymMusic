import { describe, expect, it } from "vitest";
import { checkVideo, parseIsoDuration } from "../worker/youtube";

describe("parseIsoDuration", () => {
  it.each([
    ["PT3M34S", 214],
    ["PT19S", 19],
    ["PT1H", 3600],
    ["PT1H2M3S", 3723],
    ["PT10M", 600],
    ["P1DT2H", 93600],
    ["P0D", 0],
    ["garbage", 0],
  ])("%s → %i", (text, seconds) => {
    expect(parseIsoDuration(text)).toBe(seconds);
  });
});

function apiVideo(overrides: {
  live?: string;
  embeddable?: boolean;
  privacy?: string;
  duration?: string;
  ytRating?: string;
  thumbnails?: Record<string, { url: string }>;
} = {}) {
  return {
    id: "dQw4w9WgXcQ",
    snippet: {
      title: "Song",
      channelTitle: "Artist",
      liveBroadcastContent: overrides.live ?? "none",
      thumbnails: overrides.thumbnails ?? { medium: { url: "https://i.ytimg.com/m.jpg" }, default: { url: "https://i.ytimg.com/d.jpg" } },
    },
    contentDetails: {
      duration: overrides.duration ?? "PT3M34S",
      contentRating: overrides.ytRating ? { ytRating: overrides.ytRating } : {},
    },
    status: { embeddable: overrides.embeddable ?? true, privacyStatus: overrides.privacy ?? "public" },
  };
}

describe("checkVideo", () => {
  it("accepts a normal video and uses API data", () => {
    expect(checkVideo(apiVideo())).toEqual({
      ok: true,
      video: {
        videoId: "dQw4w9WgXcQ",
        title: "Song",
        channel: "Artist",
        durationSec: 214,
        thumbnailUrl: "https://i.ytimg.com/m.jpg",
      },
    });
  });

  it("falls back to another thumbnail size", () => {
    const res = checkVideo(apiVideo({ thumbnails: { default: { url: "https://i.ytimg.com/d.jpg" } } }));
    expect(res.ok && res.video.thumbnailUrl).toBe("https://i.ytimg.com/d.jpg");
  });

  it.each([
    ["missing", undefined, /doesn't exist/],
    ["not embeddable", apiVideo({ embeddable: false }), /outside YouTube/],
    ["live", apiVideo({ live: "live", duration: "P0D" }), /Live/],
    ["upcoming premiere", apiVideo({ live: "upcoming" }), /Live/],
    ["age restricted", apiVideo({ ytRating: "ytAgeRestricted" }), /Age-restricted/],
    ["private", apiVideo({ privacy: "private" }), /private/],
    ["zero length", apiVideo({ duration: "P0D" }), /length/],
  ])("rejects %s", (_label, item, reason) => {
    const res = checkVideo(item);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toMatch(reason);
  });
});
