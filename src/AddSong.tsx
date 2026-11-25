import { useState, type FormEvent } from "react";
import type { ClientRequest, RequestResult } from "../shared/protocol";
import { parseVideoInput } from "../shared/youtube";

interface Props {
  request: (message: ClientRequest) => Promise<RequestResult>;
}

/** One box for a pasted YouTube link. (Search arrives in a later step.) */
export function AddSong({ request }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RequestResult | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const videoId = parseVideoInput(text);
    if (!videoId) {
      setResult({ ok: false, message: "Paste a YouTube link (search is coming soon)." });
      return;
    }
    setBusy(true);
    setResult(null);
    const res = await request({ type: "add", videoId });
    setBusy(false);
    setResult(res);
    if (res.ok) setText("");
  }

  return (
    <section className="card">
      <h2>Add a song</h2>
      <form onSubmit={submit} className="add-row">
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
          placeholder="Paste a YouTube link"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="YouTube link"
        />
        <button type="submit" className="primary" disabled={busy || !text.trim()}>
          {busy ? "Adding…" : "Add"}
        </button>
      </form>
      {result && (
        <p className={result.ok ? "success" : "error"} role="status">
          {result.message}
        </p>
      )}
    </section>
  );
}
