import { useEffect, useState } from "react";

export type WakeLockStatus = "off" | "on" | "unsupported" | "failed";

/**
 * Keeps the screen on while `active`. Browsers drop the lock whenever the page is hidden,
 * so it's re-requested each time the page becomes visible again.
 * Needs HTTPS (or localhost); on plain http it reports "unsupported".
 */
export function useWakeLock(active: boolean): WakeLockStatus {
  const [status, setStatus] = useState<WakeLockStatus>("off");

  useEffect(() => {
    if (!active) {
      setStatus("off");
      return;
    }
    if (!("wakeLock" in navigator)) {
      setStatus("unsupported");
      return;
    }
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;

    const acquire = async () => {
      if (document.visibilityState !== "visible" || (sentinel && !sentinel.released)) return;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (cancelled) {
          void lock.release();
          return;
        }
        sentinel = lock;
        setStatus("on");
        lock.addEventListener("release", () => {
          if (!cancelled) setStatus("off");
        });
      } catch {
        if (!cancelled) setStatus("failed");
      }
    };
    const onVisible = () => void acquire();

    void acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release();
    };
  }, [active]);

  return status;
}
