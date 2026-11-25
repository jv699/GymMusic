import { useState } from "react";
import type { ClientRequest, Member, RequestResult } from "../shared/protocol";

interface Props {
  members: Member[];
  mySessionId: string;
  amHost: boolean;
  request: (message: ClientRequest) => Promise<RequestResult>;
}

/** Who's connected. The Host gets a Remove button per person, with a confirm step. */
export function MemberList({ members, mySessionId, amHost, request }: Props) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RequestResult | null>(null);

  async function kick(sessionId: string) {
    setBusy(true);
    const res = await request({ type: "kick", sessionId });
    setBusy(false);
    setConfirming(null);
    setResult(res);
  }

  return (
    <section className="card">
      <h2>In the room ({members.length})</h2>
      <ul className="members">
        {members.map((m) => {
          const me = m.sessionId === mySessionId;
          return (
            <li key={m.sessionId} className="member">
              <span className="member-name">
                {m.name}
                {me && <span className="muted"> (you)</span>}
                {m.isHost && <span className="tag">Host</span>}
              </span>
              {amHost && !me &&
                (confirming === m.sessionId ? (
                  <span className="member-actions">
                    <button className="danger small" onClick={() => kick(m.sessionId)} disabled={busy}>
                      {busy ? "…" : `Remove ${m.name}`}
                    </button>
                    <button className="ghost small" onClick={() => setConfirming(null)} disabled={busy}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    className="ghost small"
                    onClick={() => {
                      setResult(null);
                      setConfirming(m.sessionId);
                    }}
                    aria-label={`Remove ${m.name} from the room`}
                  >
                    Remove
                  </button>
                ))}
            </li>
          );
        })}
      </ul>
      {result && <p className={result.ok ? "success" : "error"}>{result.message}</p>}
      {amHost && members.length > 1 && (
        <p className="muted small hint">
          Removed people can rejoin with the room password. To keep someone out, change the password.
        </p>
      )}
    </section>
  );
}
