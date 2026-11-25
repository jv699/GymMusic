import { useEffect, useState } from "react";

export function App() {
  const [health, setHealth] = useState<string>("checking…");

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d: { pings: number }) => setHealth(`Room is up (pinged ${d.pings} times)`))
      .catch(() => setHealth("Room unreachable"));
  }, []);

  return (
    <main className="app">
      <h1>Gym Music</h1>
      <p>{health}</p>
    </main>
  );
}
