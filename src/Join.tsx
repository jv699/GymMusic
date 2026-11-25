import { useState, type FormEvent } from "react";
import type { JoinResponse } from "../shared/protocol";
import { lastName, saveSession, type StoredSession } from "./session";

export function Join({ onJoined, message }: { onJoined: (s: StoredSession) => void; message?: string }) {
  const [name, setName] = useState(lastName);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, password }),
      });
      const data = (await res.json().catch(() => null)) as JoinResponse | null;
      if (data?.ok) {
        const session = { token: data.token, sessionId: data.sessionId, name: data.name };
        saveSession(session);
        onJoined(session);
      } else {
        setError(data?.error ?? `Couldn't join (error ${res.status}).`);
      }
    } catch {
      setError("Couldn't reach the server. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="app join">
      <h1>Gym Music</h1>
      <p className="muted">Add songs to the gym speaker queue.</p>
      {message && <p className="banner">{message}</p>}
      <form onSubmit={submit} className="stack">
        <label>
          Your name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={24}
            autoComplete="nickname"
            required
          />
        </label>
        <label>
          Room password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Joining…" : "Join"}
        </button>
      </form>
    </main>
  );
}
