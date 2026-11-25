import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ClientRequest, NowPlaying, PlayerEventType, PlayerState, RequestResult } from "../../shared/protocol";
import { useWakeLock } from "./useWakeLock";
import { loadYouTubeApi } from "./youtubeApi";

interface Props {
  nowPlaying: NowPlaying | null;
  serverOffset: number;
  request: (message: ClientRequest) => Promise<RequestResult>;
  send: (message: ClientRequest) => void;
  /** Filled in here so useRoom can report the player's state when the socket reconnects. */
  playerStateRef: RefObject<(() => PlayerState | null) | null>;
}

/** If the server says "playing" but the player hasn't started after this long, ask for a tap. */
const STUCK_AFTER_MS = 4000;

/**
 * The Host's YouTube player and controls. The server decides what should be playing;
 * this component makes the player match and reports back what the player actually does.
 *
 * One YT.Player is created for the whole hosting session and songs are switched with
 * loadVideoById, which keeps the browser's "user tapped to allow sound" permission.
 */
export function HostPanel({ nowPlaying, serverOffset, request, send, playerStateRef }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YT.Player | null>(null);
  /** Queue item currently loaded in the player. */
  const loadedItemRef = useRef<string | null>(null);
  const nowPlayingRef = useRef(nowPlaying);
  const serverOffsetRef = useRef(serverOffset);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [playerState, setPlayerState] = useState<number>(-1);
  const [hasPlayed, setHasPlayed] = useState(false);
  const [stuck, setStuck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wakeLock = useWakeLock(hasPlayed);

  useEffect(() => {
    nowPlayingRef.current = nowPlaying;
    serverOffsetRef.current = serverOffset;
  }, [nowPlaying, serverOffset]);

  const report = useCallback(
    (event: PlayerEventType, extra: { position?: number; errorCode?: number } = {}) => {
      const itemId = loadedItemRef.current;
      if (itemId && itemId === nowPlayingRef.current?.item.id) {
        send({ type: "playerEvent", itemId, event, ...extra });
      }
    },
    [send],
  );

  // Create the player once. YT.Player replaces the element it's given, so we hand it a
  // child div created here rather than one React manages.
  useEffect(() => {
    let cancelled = false;
    const mount = mountRef.current!;
    loadYouTubeApi()
      .then((YTApi) => {
        if (cancelled) return;
        const target = document.createElement("div");
        mount.appendChild(target);
        playerRef.current = new YTApi.Player(target, {
          width: "100%",
          height: "100%",
          playerVars: { playsinline: 1, rel: 0, origin: location.origin },
          events: {
            onReady: () => setReady(true),
            onStateChange: (e) => {
              setPlayerState(e.data);
              const position = e.target.getCurrentTime();
              if (e.data === YT.PlayerState.PLAYING) {
                setHasPlayed(true);
                setStuck(false);
                report("playing", { position });
              } else if (e.data === YT.PlayerState.PAUSED) {
                // A pause while the page is hidden is the phone stopping playback, not the Host.
                report(document.visibilityState === "hidden" ? "backgrounded" : "paused", { position });
              } else if (e.data === YT.PlayerState.ENDED) {
                report("ended");
              }
            },
            onError: (e) => report("error", { errorCode: e.data }),
          },
        });
      })
      .catch((err: Error) => setLoadError(err.message));
    return () => {
      cancelled = true;
      playerRef.current?.destroy();
      playerRef.current = null;
      loadedItemRef.current = null;
      mount.replaceChildren();
    };
  }, [report]);

  // When the phone locks or the Host switches apps, iOS stops the player. Tell the room right
  // away (this may be the last chance before the page is frozen); when the page is back,
  // report what the player is actually doing.
  useEffect(() => {
    const onVisibility = () => {
      const p = playerRef.current;
      if (!p || !ready) return;
      const state = p.getPlayerState();
      const position = p.getCurrentTime();
      if (document.visibilityState === "hidden") {
        if (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) report("backgrounded", { position });
      } else if (state === YT.PlayerState.PLAYING) {
        report("playing", { position });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [ready, report]);

  // Let useRoom ask what the player is doing when the socket reconnects.
  useEffect(() => {
    playerStateRef.current = () => {
      const p = playerRef.current;
      const itemId = loadedItemRef.current;
      if (!p || !itemId || !ready) return null;
      const s = p.getPlayerState();
      const state = s === YT.PlayerState.ENDED ? "ended" : s === YT.PlayerState.PLAYING || s === YT.PlayerState.BUFFERING ? "playing" : "paused";
      return { itemId, state, position: p.getCurrentTime() };
    };
    return () => {
      playerStateRef.current = null;
    };
  }, [playerStateRef, ready]);

  // Make the player match the server.
  const itemId = nowPlaying?.item.id;
  const status = nowPlaying?.status;
  useEffect(() => {
    const p = playerRef.current;
    if (!ready || !p) return;
    const np = nowPlayingRef.current;
    if (!np) {
      if (loadedItemRef.current) p.stopVideo();
      loadedItemRef.current = null;
      return;
    }
    if (np.item.id !== loadedItemRef.current) {
      loadedItemRef.current = np.item.id;
      const startSeconds =
        np.status === "paused"
          ? np.pausedAtPosition
          : np.startedAt !== null
            ? Math.max(0, (Date.now() + serverOffsetRef.current - np.startedAt) / 1000)
            : 0;
      if (np.status === "playing") p.loadVideoById({ videoId: np.item.videoId, startSeconds });
      else p.cueVideoById({ videoId: np.item.videoId, startSeconds });
      return;
    }
    const state = p.getPlayerState();
    if (np.status === "paused" && state === YT.PlayerState.PLAYING) p.pauseVideo();
    // Never from ENDED: the server is about to advance, and playing would restart the song.
    if (np.status === "playing" && state !== YT.PlayerState.PLAYING && state !== YT.PlayerState.BUFFERING && state !== YT.PlayerState.ENDED) {
      p.playVideo();
    }
  }, [ready, itemId, status]);

  // Browsers block sound until someone taps. If we should be playing but aren't, say so.
  const shouldBePlaying = status === "playing";
  const isPlaying = playerState === YT_PLAYING || playerState === YT_BUFFERING;
  useEffect(() => {
    if (!shouldBePlaying || isPlaying) {
      setStuck(false);
      return;
    }
    const t = setTimeout(() => setStuck(true), STUCK_AFTER_MS);
    return () => clearTimeout(t);
  }, [shouldBePlaying, isPlaying, itemId]);

  /** Must run synchronously inside the tap so the browser counts it as user-initiated. */
  function startPlaying() {
    const p = playerRef.current;
    if (!p) return;
    p.playVideo();
    if (status === "paused") void request({ type: "hostResume" });
  }

  async function control(type: "hostSkip" | "hostPause" | "hostResume" | "releaseHost") {
    // After the page has been in the background, iOS only allows playback that starts inside a tap.
    if (type === "hostResume") playerRef.current?.playVideo();
    setBusy(true);
    setError(null);
    const res = await request({ type });
    setBusy(false);
    if (!res.ok) setError(res.message);
  }

  const needsTap = !!nowPlaying && (!hasPlayed || stuck) && !isPlaying;
  const pausedInBackground = status === "paused" && nowPlaying?.pauseReason === "background";

  return (
    <section className="card host">
      <h2>You're the Host</h2>
      {loadError && <p className="error">{loadError}</p>}

      <div className="player-frame" ref={mountRef} />

      {pausedInBackground && !isPlaying && (
        <div className="stack-sm">
          <button className="primary big" onClick={() => control("hostResume")} disabled={busy || !ready}>
            ▶ Resume
          </button>
          <p className="muted small">The music stopped when your phone locked or you left this page.</p>
        </div>
      )}
      {needsTap && !pausedInBackground && (
        <div className="stack-sm">
          <button className="primary big" onClick={startPlaying} disabled={!ready}>
            ▶ Start playing
          </button>
          {stuck && hasPlayed && <p className="muted small">Playback stopped. Tap to continue.</p>}
          {stuck && !hasPlayed && (
            <p className="muted small">Still nothing? Tap the play button on the video itself.</p>
          )}
        </div>
      )}
      {!nowPlaying && <p className="muted">Waiting for someone to add a song.</p>}

      <div className="controls">
        {status !== "paused" ? (
          <button onClick={() => control("hostPause")} disabled={busy || !nowPlaying}>Pause</button>
        ) : (
          !pausedInBackground && <button onClick={() => control("hostResume")} disabled={busy}>Resume</button>
        )}
        <button onClick={() => control("hostSkip")} disabled={busy || !nowPlaying}>Skip</button>
        <button className="ghost" onClick={() => control("releaseHost")} disabled={busy}>Stop</button>
      </div>
      {error && <p className="error">{error}</p>}

      <div className="muted small tips">
        <p>
          Keep this page open and the screen on. Plugging in is a good idea.
          {wakeLock === "on" && " The screen will stay awake while this page is open."}
          {(wakeLock === "unsupported" || wakeLock === "failed") &&
            " This browser can't keep the screen awake by itself, so turn off auto-lock."}
        </p>
        {IS_IOS && (
          <p>
            <strong>iPhone:</strong> music stops if you lock the phone or switch apps. While hosting, set
            Settings › Display &amp; Brightness › Auto-Lock to <em>Never</em>, or use Guided Access
            (Settings › Accessibility) to keep the phone in Safari.
          </p>
        )}
      </div>
    </section>
  );
}

/** iPhone/iPad, including iPads that report a Mac user agent. */
const IS_IOS =
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// YT.PlayerState values, usable before the API script has loaded.
const YT_PLAYING = 1;
const YT_BUFFERING = 3;
