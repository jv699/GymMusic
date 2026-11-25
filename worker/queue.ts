/** Pure queue rules, kept free of storage so they're easy to test. */
import type { QueueItem } from "../shared/protocol";
import { CONFIG } from "./config";

export interface FinishedItem {
  item: QueueItem;
  finishedAt: number;
}

/** Why a video can't be added right now, or null if it can. */
export function duplicateReason(
  videoId: string,
  state: { nowPlaying: QueueItem | null; queue: QueueItem[]; lastFinished: FinishedItem | null },
  now: number,
): string | null {
  if (state.nowPlaying?.videoId === videoId) {
    return `That's playing right now (added by ${state.nowPlaying.addedBy.name}).`;
  }
  const queued = state.queue.find((q) => q.videoId === videoId);
  if (queued) return `That's already in the queue (added by ${queued.addedBy.name}).`;

  const windowMs = CONFIG.duplicateWindowMinutes * 60_000;
  if (state.lastFinished && now - state.lastFinished.finishedAt < windowMs) {
    const { item, finishedAt } = state.lastFinished;
    const ago = Math.floor((now - finishedAt) / 60_000);
    const wait = Math.max(1, Math.ceil((finishedAt + windowMs - now) / 60_000));
    const when = ago < 1 ? "just played" : `played ${ago} min ago`;
    return `That ${when} (added by ${item.addedBy.name}). It can be added again in ${wait} min.`;
  }
  return null;
}

/**
 * Vote-to-skip tally. Votes from people who are no longer connected don't count, and the
 * threshold depends on how many people are connected right now (Host included).
 */
export function tallySkipVotes(
  voters: readonly string[],
  connected: ReadonlySet<string>,
): { voters: string[]; needed: number; skip: boolean } {
  const live = voters.filter((v, i) => connected.has(v) && voters.indexOf(v) === i);
  const needed = CONFIG.skipVotesNeeded(connected.size);
  return { voters: live, needed, skip: connected.size > 0 && live.length >= needed };
}

/** Lowercase, trim, collapse whitespace: "  Eye of  the Tiger " and "eye of the tiger" share a cache entry. */
export function normalizeQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * YouTube's daily quota resets at midnight Pacific time. Returns that moment (ms) after `now`.
 */
export function nextPacificMidnight(now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour12: false,
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(now));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const sinceMidnight = ((get("hour") % 24) * 3600 + get("minute") * 60 + get("second")) * 1000 + (now % 1000);
  return now - sinceMidnight + 24 * 3600 * 1000;
}
