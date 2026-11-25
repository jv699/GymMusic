import { useEffect, useRef } from "react";
import type { PlayerState } from "../shared/protocol";
import { AddSong } from "./AddSong";
import { HostPanel } from "./host/HostPanel";
import { HostClaim } from "./HostClaim";
import { NowPlayingCard } from "./NowPlayingCard";
import { QueueList } from "./QueueList";
import type { StoredSession } from "./session";
import { useRoom, type ConnectionStatus } from "./useRoom";

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: "Connecting…",
  open: "Connected",
  reconnecting: "Reconnecting…",
};

const NOTICE_MS = 8000;

export function RoomView({
  session,
  onLeave,
  onUnauthorized,
}: {
  session: StoredSession;
  onLeave: () => void;
  onUnauthorized: () => void;
}) {
  const playerStateRef = useRef<(() => PlayerState | null) | null>(null);
  const { status, room, notice, dismissNotice, request, send, isPlayerTab, serverOffset } = useRoom(
    session.token,
    onUnauthorized,
    playerStateRef,
  );
  const members = room?.members ?? [];
  const amHost = members.some((m) => m.sessionId === session.sessionId && m.isHost);

  // Notices fade out on their own.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(dismissNotice, NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice, dismissNotice]);

  return (
    <main className="app">
      <header className="topbar">
        <h1>Gym Music</h1>
        <span className={`pill ${status}`}>{STATUS_LABEL[status]}</span>
        <button className="ghost" onClick={onLeave}>Leave</button>
      </header>

      {notice && (
        <p className="banner" role="status" onClick={dismissNotice}>{notice}</p>
      )}

      <NowPlayingCard
        nowPlaying={room?.nowPlaying ?? null}
        host={room?.host ?? null}
        skip={room?.skip ?? { voters: [], needed: 1 }}
        mySessionId={session.sessionId}
        queueLength={room?.queue.length ?? 0}
        serverOffset={serverOffset}
        request={request}
      />

      {isPlayerTab && (
        <HostPanel
          nowPlaying={room?.nowPlaying ?? null}
          serverOffset={serverOffset}
          request={request}
          send={send}
          playerStateRef={playerStateRef}
        />
      )}

      <AddSong token={session.token} request={request} onUnauthorized={onUnauthorized} />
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

      {!isPlayerTab && room && (
        <HostClaim host={room.host} hostingElsewhere={amHost} request={request} />
      )}
    </main>
  );
}
