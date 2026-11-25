import { useState, type FormEvent } from "react";
import type { ClientRequest, HostInfo, RequestResult } from "../shared/protocol";

interface Props {
  host: HostInfo | null;
  /** True when this person is the Host but playing in a different tab. */
  hostingElsewhere: boolean;
  request: (message: ClientRequest) => Promise<RequestResult>;
}

/** "Become Host" button that expands into a PIN form. */
export function HostClaim({ host, hostingElsewhere, request }: Props) {
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = hostingElsewhere ? "Play from this tab instead" : host ? `Take over from ${host.name}` : "Become Host";

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const res = await request({ type: "claimHost", pin });
    setBusy(false);
    if (res.ok) {
      setOpen(false);
      setPin("");
    } else {
      setError(res.message);
    }
  }

  if (!open) {
    return (
      <button className="ghost wide" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }
  return (
    <section className="card">
      <h2>{label}</h2>
      <p className="muted small">
        The Host's phone plays the music through the speaker. Enter the Host PIN.
      </p>
      <form onSubmit={submit} className="add-row">
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          aria-label="Host PIN"
          placeholder="PIN"
          autoFocus
        />
        <button type="submit" className="primary" disabled={busy || !pin}>
          {busy ? "…" : "Host"}
        </button>
        <button type="button" className="ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
