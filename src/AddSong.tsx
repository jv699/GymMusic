import { useState, type FormEvent } from "react";
import type { ClientRequest, RequestResult, SearchResponse, SearchResult } from "../shared/protocol";
import { parseVideoInput } from "../shared/youtube";
import { formatDuration } from "./format";

interface Props {
  token: string;
  request: (message: ClientRequest) => Promise<RequestResult>;
  onUnauthorized: (message: string) => void;
}

type ItemState = { adding: true } | { added: true } | { error: string };

/** One box: a pasted YouTube link is added directly; anything else is searched. */
export function AddSong({ token, request, onUnauthorized }: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<RequestResult | null>(null);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [itemStates, setItemStates] = useState<Record<string, ItemState>>({});

  async function submit(event: FormEvent) {
    event.preventDefault();
    const input = text.trim();
    if (!input) return;
    setBusy(true);
    setMessage(null);

    const videoId = parseVideoInput(input);
    if (videoId) {
      const res = await request({ type: "add", videoId });
      // A bare 11-character word (e.g. "linkinpark1") looks like a video ID; if no such
      // video exists, treat it as a search instead.
      const bareWord = !/[/.]/.test(input);
      if (res.ok || !bareWord || !/doesn't exist/.test(res.message)) {
        setBusy(false);
        setMessage(res);
        if (res.ok) {
          setText("");
          setResults(null);
        }
        return;
      }
    }
    await search(input);
    setBusy(false);
  }

  async function search(query: string) {
    let data: SearchResponse;
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      data = (await res.json()) as SearchResponse;
      if (res.status === 401) {
        onUnauthorized(!data.ok ? data.message : "Please join again.");
        return;
      }
    } catch {
      setMessage({ ok: false, message: "Couldn't reach the server. Check your connection." });
      return;
    }
    if (!data.ok) {
      setResults(null);
      setMessage({ ok: false, message: data.message });
      return;
    }
    setItemStates({});
    setResults(data.results);
    if (data.results.length === 0) setMessage({ ok: false, message: "No songs found. Try different words." });
  }

  async function addResult(result: SearchResult) {
    setItemStates((s) => ({ ...s, [result.videoId]: { adding: true } }));
    const res = await request({ type: "add", videoId: result.videoId });
    setItemStates((s) => ({ ...s, [result.videoId]: res.ok ? { added: true } : { error: res.message } }));
  }

  function clear() {
    setResults(null);
    setMessage(null);
    setText("");
  }

  return (
    <section className="card">
      <h2>Add a song</h2>
      <form onSubmit={submit} className="add-row" role="search">
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setMessage(null);
          }}
          placeholder="Search or paste a YouTube link"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Search for a song or paste a YouTube link"
        />
        <button type="submit" className="primary" disabled={busy || !text.trim()}>
          {busy ? "…" : parseVideoInput(text) ? "Add" : "Search"}
        </button>
      </form>
      {message && (
        <p className={message.ok ? "success" : "error"} role="status">
          {message.message}
        </p>
      )}

      {results && results.length > 0 && (
        <>
          <div className="results-head">
            <span className="muted small">{results.length} results</span>
            <button className="ghost small" onClick={clear}>Clear</button>
          </div>
          <ul className="queue results">
            {results.map((r) => {
              const state = itemStates[r.videoId];
              return (
                <li key={r.videoId}>
                  <div className="song">
                    <img src={r.thumbnailUrl} alt="" className="thumb" loading="lazy" />
                    <div className="song-text">
                      <strong className="title">{r.title}</strong>
                      <span className="muted">
                        {r.channel} · {formatDuration(r.durationSec)}
                      </span>
                    </div>
                    <button
                      className={state && "added" in state ? "ghost small" : "primary small"}
                      onClick={() => addResult(r)}
                      disabled={!!state && ("adding" in state || "added" in state)}
                      aria-label={`Add ${r.title}`}
                    >
                      {state && "added" in state ? "Added ✓" : state && "adding" in state ? "…" : "Add"}
                    </button>
                  </div>
                  {state && "error" in state && <p className="error small">{state.error}</p>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
