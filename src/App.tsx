import { useCallback, useState } from "react";
import { Join } from "./Join";
import { RoomView } from "./RoomView";
import { clearSession, loadSession, type StoredSession } from "./session";

export function App() {
  const [session, setSession] = useState<StoredSession | null>(loadSession);
  const [joinMessage, setJoinMessage] = useState<string | undefined>();

  const leave = useCallback(() => {
    clearSession();
    setJoinMessage(undefined);
    setSession(null);
  }, []);

  const unauthorized = useCallback(() => {
    clearSession();
    setJoinMessage("Your session ended (the room password may have changed). Please join again.");
    setSession(null);
  }, []);

  if (!session) return <Join onJoined={setSession} message={joinMessage} />;
  return <RoomView session={session} onLeave={leave} onUnauthorized={unauthorized} />;
}
