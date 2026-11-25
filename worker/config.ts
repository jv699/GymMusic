/** Tunable room rules. Secrets live in env (see .dev.vars.example), not here. */
export const CONFIG = {
  /** A video can't be re-added within this many minutes of finishing. */
  duplicateWindowMinutes: 120,
  /** How long cached search results are reused. */
  searchCacheTtlDays: 7,
  /** How many finished songs to remember. */
  historyLength: 50,
  /** Votes needed to skip with n people connected (Host included). */
  skipVotesNeeded: (n: number) => Math.floor(n / 2) + 1,
  /** Display name length limits. */
  nameMaxLength: 24,
} as const;
