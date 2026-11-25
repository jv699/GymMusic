import type { StoredSession } from "./session";
import { useRoom, type ConnectionStatus } from "./useRoom";

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "Connecting…",
  open: "Connected",
  reconnecting: "Reconnecting…",
};

export function RoomView({
  session,
  onLeave,
  onUnauthorized,
}: {
  session: StoredSession;
  onLeave: () => void;
  onUnauthorized: () => void;
}) {
  const { status, room, notice, dismissNotice } = useRoom(session.token, onUnauthorized);
  const members = room?.members ?? [];

  return (
    <main className="app">
      <header className="topbar">
        <h1>Gym Music</h1>
        <span className={`pill ${status}`}>{STATUS_LABEL[status]}</span>
        <button className="ghost" onClick={onLeave}>Leave</button>
      </header>

      {notice && (
        <p className="banner" onClick={dismissNotice}>{notice}</p>
      )}

      <section className="card">
        <h2>Now playing</h2>
        <p className="muted">Nothing yet. The queue arrives in the next step.</p>
      </section>

      <section className="card">
        <h2>In the room ({members.length})</h2>
        <ul className="members">
          {members.map((m) => (
            <li key={m.sessionId}>
              {m.name}
              {m.sessionId === session.sessionId && <span className="muted"> (you)</span>}
              {m.isHost && <span className="tag">Host</span>}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
