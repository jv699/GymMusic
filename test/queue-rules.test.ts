import { describe, expect, it } from "vitest";
import type { QueueItem } from "../shared/protocol";
import { duplicateReason, nextPacificMidnight, normalizeQuery, tallySkipVotes } from "../worker/queue";

const MIN = 60_000;
const now = 1_000_000_000_000;

function item(videoId: string, name = "Bob"): QueueItem {
  return {
    id: `item-${videoId}`,
    videoId,
    title: "T",
    channel: "C",
    durationSec: 200,
    thumbnailUrl: "",
    addedBy: { sessionId: `s-${name}`, name },
    addedAt: now,
  };
}

const empty = { nowPlaying: null, queue: [], lastFinished: null };

describe("duplicateReason", () => {
  it("allows a fresh video", () => {
    expect(duplicateReason("aaaaaaaaaaa", empty, now)).toBeNull();
  });

  it("rejects the song that's playing, naming who added it", () => {
    expect(duplicateReason("aaaaaaaaaaa", { ...empty, nowPlaying: item("aaaaaaaaaaa", "Cara") }, now)).toMatch(
      /playing right now \(added by Cara\)/,
    );
  });

  it("rejects a queued song, naming who added it", () => {
    const queue = [item("bbbbbbbbbbb"), item("aaaaaaaaaaa", "Dana")];
    expect(duplicateReason("aaaaaaaaaaa", { ...empty, queue }, now)).toMatch(/already in the queue \(added by Dana\)/);
  });

  it("rejects a song that finished within 120 minutes, with time until allowed", () => {
    const lastFinished = { item: item("aaaaaaaaaaa", "Eli"), finishedAt: now - 30 * MIN };
    expect(duplicateReason("aaaaaaaaaaa", { ...empty, lastFinished }, now)).toBe(
      "That played 30 min ago (added by Eli). It can be added again in 90 min.",
    );
  });

  it("says 'just played' for a song that finished under a minute ago", () => {
    const lastFinished = { item: item("aaaaaaaaaaa", "Fay"), finishedAt: now - 20_000 };
    expect(duplicateReason("aaaaaaaaaaa", { ...empty, lastFinished }, now)).toBe(
      "That just played (added by Fay). It can be added again in 120 min.",
    );
  });

  it("allows a song that finished exactly 120 minutes ago", () => {
    const lastFinished = { item: item("aaaaaaaaaaa"), finishedAt: now - 120 * MIN };
    expect(duplicateReason("aaaaaaaaaaa", { ...empty, lastFinished }, now)).toBeNull();
  });

  it("rounds the wait up so it never says 0 min", () => {
    const lastFinished = { item: item("aaaaaaaaaaa"), finishedAt: now - 120 * MIN + 1000 };
    expect(duplicateReason("aaaaaaaaaaa", { ...empty, lastFinished }, now)).toMatch(/again in 1 min/);
  });
});

describe("tallySkipVotes", () => {
  const people = (n: number) => new Set(Array.from({ length: n }, (_, i) => `s${i}`));

  it.each([
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 3],
    [5, 3],
    [10, 6],
  ])("with %i connected, needs %i votes", (n, needed) => {
    expect(tallySkipVotes([], people(n)).needed).toBe(needed);
  });

  it("skips exactly when the threshold is reached", () => {
    expect(tallySkipVotes(["s0"], people(3)).skip).toBe(false);
    expect(tallySkipVotes(["s0", "s1"], people(3)).skip).toBe(true);
  });

  it("drops votes from people who left", () => {
    const t = tallySkipVotes(["s0", "gone"], people(3));
    expect(t.voters).toEqual(["s0"]);
    expect(t.skip).toBe(false);
  });

  it("a voter leaving can lower the bar enough to skip", () => {
    // 4 people need 3. Two vote, then a non-voter leaves: 3 people need 2.
    expect(tallySkipVotes(["s0", "s1"], people(4)).skip).toBe(false);
    expect(tallySkipVotes(["s0", "s1"], people(3)).skip).toBe(true);
  });

  it("ignores duplicate votes", () => {
    expect(tallySkipVotes(["s0", "s0"], people(3)).voters).toEqual(["s0"]);
  });

  it("never skips with nobody connected", () => {
    expect(tallySkipVotes([], new Set()).skip).toBe(false);
  });
});

describe("normalizeQuery", () => {
  it("lowercases, trims and collapses whitespace", () => {
    expect(normalizeQuery("  Eye of\t the   TIGER \n")).toBe("eye of the tiger");
  });
});

describe("nextPacificMidnight", () => {
  it("returns the next midnight in Los Angeles (summer, UTC-7)", () => {
    // 2026-07-15 10:30 PDT = 17:30 UTC → next midnight PDT = 2026-07-16 07:00 UTC
    expect(new Date(nextPacificMidnight(Date.UTC(2026, 6, 15, 17, 30))).toISOString()).toBe("2026-07-16T07:00:00.000Z");
  });
  it("returns the next midnight in Los Angeles (winter, UTC-8)", () => {
    // 2026-11-25 23:59 PST = 2026-11-26 07:59 UTC → next midnight = 2026-11-26 08:00 UTC
    expect(new Date(nextPacificMidnight(Date.UTC(2026, 10, 26, 7, 59))).toISOString()).toBe("2026-11-26T08:00:00.000Z");
  });
  it("just after midnight waits a full day", () => {
    expect(nextPacificMidnight(Date.UTC(2026, 10, 26, 8, 0, 1)) - Date.UTC(2026, 10, 26, 8, 0, 1)).toBe(86_400_000 - 1000);
  });
});
