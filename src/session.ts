/** Persisted login. Storage can be unavailable (private mode, blocked site data), so every access is guarded. */

export interface StoredSession {
  token: string;
  sessionId: string;
  name: string;
}

const SESSION_KEY = "gymmusic.session";
const LAST_NAME_KEY = "gymmusic.lastName";

export function loadSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<StoredSession>;
    return typeof s.token === "string" && typeof s.sessionId === "string" && typeof s.name === "string"
      ? { token: s.token, sessionId: s.sessionId, name: s.name }
      : null;
  } catch {
    return null;
  }
}

export function saveSession(session: StoredSession): void {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    localStorage.setItem(LAST_NAME_KEY, session.name);
  } catch {
    // Still works for this visit; just won't be remembered.
  }
}

export function clearSession(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

export function lastName(): string {
  try {
    return localStorage.getItem(LAST_NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Whether this tab is the Host's player. Per-tab (sessionStorage) so a reload can resume hosting. */
const PLAYER_TAB_KEY = "gymmusic.playerTab";

export function loadPlayerTab(): boolean {
  try {
    return sessionStorage.getItem(PLAYER_TAB_KEY) === "1";
  } catch {
    return false;
  }
}

export function savePlayerTab(value: boolean): void {
  try {
    if (value) sessionStorage.setItem(PLAYER_TAB_KEY, "1");
    else sessionStorage.removeItem(PLAYER_TAB_KEY);
  } catch {
    // ignore
  }
}
