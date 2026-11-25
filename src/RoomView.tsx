import { AddSong } from "./AddSong";
import { NowPlayingCard } from "./NowPlayingCard";
import { QueueList } from "./QueueList";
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
  const { status, room, notice, dismissNotice, request } = useRoom(session.token, onUnauthorized);
  const members = room?.members ?? [];
  const amHost = members.some((m) => m.sessionId === session.sessionId && m.isHost);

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

      <NowPlayingCard nowPlaying={room?.nowPlaying ?? null} />
      <AddSong request={request} />
      <QueueList queue={room?.queue ?? []} mySessionId={session.sessionId} amHost={amHost} request={request} />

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
