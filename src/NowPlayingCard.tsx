import type { HostInfo, NowPlaying } from "../shared/protocol";
import { formatDuration } from "./format";
import { useNow } from "./useNow";

interface Props {
  nowPlaying: NowPlaying | null;
  host: HostInfo | null;
  queueLength: number;
  serverOffset: number;
}

function statusText(np: NowPlaying, host: HostInfo | null): string | null {
  switch (np.status) {
    case "paused":
      return "Paused by the Host";
    case "waiting-for-host":
      return host ? `Waiting for ${host.name} (Host) to reconnect` : "Waiting for someone to become Host";
    case "playing":
      return np.startedAt === null ? "Starting…" : null;
  }
}

export function NowPlayingCard({ nowPlaying, host, queueLength, serverOffset }: Props) {
  const ticking = nowPlaying?.status === "playing" && nowPlaying.startedAt !== null;
  const now = useNow(ticking) + serverOffset;

  if (!nowPlaying) {
    return (
      <section className="card">
        <h2>Now playing</h2>
        <p className="muted">
          {queueLength > 0 && !host ? "Songs are queued. Waiting for someone to become Host." : "Nothing is playing. Add a song below."}
        </p>
      </section>
    );
  }

  const { item } = nowPlaying;
  const position = ticking ? (now - nowPlaying.startedAt!) / 1000 : nowPlaying.pausedAtPosition;
  const clamped = Math.min(item.durationSec, Math.max(0, position));
  const status = statusText(nowPlaying, host);

  return (
    <section className="card">
      <h2>Now playing</h2>
      <div className="song">
        <img src={item.thumbnailUrl} alt="" className="thumb large" />
        <div className="song-text">
          <strong className="title">{item.title}</strong>
          <span className="muted">{item.channel}</span>
          <span className="muted">Added by {item.addedBy.name}</span>
        </div>
      </div>
      <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={item.durationSec} aria-valuenow={Math.round(clamped)}>
        <div className="progress-fill" style={{ width: `${(clamped / item.durationSec) * 100}%` }} />
      </div>
      <div className="progress-times muted small">
        <span>{formatDuration(clamped)}</span>
        {status && <span className="warn">{status}</span>}
        <span>{formatDuration(item.durationSec)}</span>
      </div>
    </section>
  );
}
