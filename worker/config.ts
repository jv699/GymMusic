/** Tunable room rules. Secrets live in env (see .dev.vars.example), not here. */
export const CONFIG = {
  /** A video can't be re-added within this many minutes of finishing. */
  duplicateWindowMinutes: 120,
  /** How long cached search results are reused. */
  searchCacheTtlDays: 7,
  /** Results per search. */
  searchResults: 10,
  /** Uncached searches one person can run per hour (each costs ~101 of 10,000 daily quota units). */
  searchesPerSessionPerHour: 30,
  /** Longest search query accepted. */
  searchMaxLength: 100,
  /** How many finished songs to remember. */
  historyLength: 50,
  /** Votes needed to skip with n people connected (Host included). */
  skipVotesNeeded: (n: number) => Math.floor(n / 2) + 1,
  /** Display name length limits (in characters). */
  nameMaxLength: 24,
  /** Failed password/PIN attempts allowed per IP within the window. */
  authFailureLimit: 10,
  authFailureWindowMinutes: 10,
} as const;
