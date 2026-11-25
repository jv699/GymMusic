import { useState } from "react";
import type { ClientRequest, QueueItem, RequestResult } from "../shared/protocol";
import { formatDuration, formatTotal } from "./format";

interface Props {
  queue: QueueItem[];
  mySessionId: string;
  amHost: boolean;
  request: (message: ClientRequest) => Promise<RequestResult>;
}

export function QueueList({ queue, mySessionId, amHost, request }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const total = queue.reduce((sum, item) => sum + item.durationSec, 0);

  async function remove(item: QueueItem) {
    setRemoving(item.id);
    setError(null);
    const res = await request({ type: "remove", itemId: item.id });
    setRemoving(null);
    if (!res.ok) setError(res.message);
  }

  return (
    <section className="card">
      <h2>
        Up next{queue.length > 0 && ` · ${queue.length} ${queue.length === 1 ? "song" : "songs"}, ${formatTotal(total)}`}
      </h2>
      {error && <p className="error">{error}</p>}
      {queue.length === 0 ? (
        <p className="muted">The queue is empty.</p>
      ) : (
        <ol className="queue">
          {queue.map((item) => {
            const mine = item.addedBy.sessionId === mySessionId;
            return (
              <li key={item.id} className="song">
                <img src={item.thumbnailUrl} alt="" className="thumb" loading="lazy" />
                <div className="song-text">
                  <strong className="title">{item.title}</strong>
                  <span className="muted">
                    {formatDuration(item.durationSec)} · {mine ? "you" : item.addedBy.name}
                  </span>
                </div>
                {(mine || amHost) && (
                  <button
                    className="ghost small"
                    onClick={() => remove(item)}
                    disabled={removing === item.id}
                    aria-label={`Remove ${item.title}`}
                  >
                    {removing === item.id ? "…" : "Remove"}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
