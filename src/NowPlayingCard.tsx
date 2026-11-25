import type { NowPlaying } from "../shared/protocol";
import { formatDuration } from "./format";

const STATUS_TEXT = {
  playing: null,
  paused: "Paused by the Host",
  "waiting-for-host": "Waiting for the Host to reconnect",
} as const;

export function NowPlayingCard({ nowPlaying }: { nowPlaying: NowPlaying | null }) {
  if (!nowPlaying) {
    return (
      <section className="card">
        <h2>Now playing</h2>
        <p className="muted">Nothing is playing. Add a song below.</p>
      </section>
    );
  }
  const { item, status } = nowPlaying;
  return (
    <section className="card">
      <h2>Now playing</h2>
      <div className="song">
        <img src={item.thumbnailUrl} alt="" className="thumb large" />
        <div className="song-text">
          <strong className="title">{item.title}</strong>
          <span className="muted">
            {item.channel} · {formatDuration(item.durationSec)}
          </span>
          <span className="muted">Added by {item.addedBy.name}</span>
          {STATUS_TEXT[status] && <span className="warn">{STATUS_TEXT[status]}</span>}
        </div>
      </div>
    </section>
  );
}
