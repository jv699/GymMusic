/**
 * Integration tests for the Worker and the Room Durable Object, running in the Workers
 * runtime with isolated storage per test. YouTube is faked (see fake-youtube.js).
 */
import { evictAllDurableObjects, reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, Client, closeAll, fakeYouTubeCalls, join, PASSWORD, PIN, resetFakeYouTube, search } from "./helpers";

beforeEach(resetFakeYouTube);
// Each test starts with an empty room: close its sockets, then wipe Durable Object storage.
afterEach(async () => {
  closeAll();
  await reset();
});

/** Alice adds songs; Hank becomes Host and the first song starts. */
async function roomWithHost(videoIds: string[]) {
  const { user: alice, client: a } = await Client.joinAndConnect("Alice");
  for (const videoId of videoIds) expect((await a.request({ type: "add", videoId })).ok).toBe(true);
  const { user: hank, client: h } = await Client.joinAndConnect("Hank");
  expect((await h.request({ type: "claimHost", pin: PIN })).ok).toBe(true);
  return { alice, a, hank, h };
}

describe("joining", () => {
  it("rejects a wrong password and rate-limits repeated failures", async () => {
    const wrong = await api("/api/join", { method: "POST", body: JSON.stringify({ name: "Eve", password: "nope" }) });
    expect(wrong.status).toBe(401);
    for (let i = 0; i < 9; i++) {
      await api("/api/join", { method: "POST", body: JSON.stringify({ name: "Eve", password: "nope" }) });
    }
    const locked = await api("/api/join", { method: "POST", body: JSON.stringify({ name: "Eve", password: PASSWORD }) });
    expect(locked.status).toBe(429);
  });

  it("cleans names and rejects empty or too-long ones", async () => {
    expect((await join("  Alice‮   Smith ")).name).toBe("Alice Smith");
    const blank = await api("/api/join", { method: "POST", body: JSON.stringify({ name: "   ", password: PASSWORD }) });
    expect(blank.status).toBe(400);
    const long = await api("/api/join", { method: "POST", body: JSON.stringify({ name: "x".repeat(25), password: PASSWORD }) });
    expect(long.status).toBe(400);
  });

  it("closes a socket with 4001 when the token is forged", async () => {
    const { token } = await join("Alice");
    const forged = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    const c = await Client.connect(forged); // resolves once the close arrives
    expect(c.closeCode).toBe(4001);
  });

  it("lists members once per person, even with two tabs", async () => {
    const { user, client: a } = await Client.joinAndConnect("Alice");
    await Client.connect(user.token);
    await Client.joinAndConnect("Bob");
    await a.waitFor((r) => r.members.length === 2, "two members");
    expect(a.snap.members.map((m) => m.name).sort()).toEqual(["Alice", "Bob"]);
  });
});

describe("queue", () => {
  it("plays songs first come, first served", async () => {
    const { client: a } = await Client.joinAndConnect("Alice");
    const { client: b } = await Client.joinAndConnect("Bob");
    await a.request({ type: "add", videoId: "aaaaaaaaaa1" });
    await b.request({ type: "add", videoId: "aaaaaaaaaa2" });
    await a.request({ type: "add", videoId: "aaaaaaaaaa3" });
    await a.waitFor((r) => r.queue.length === 3, "three queued");
    expect(a.snap.queue.map((i) => i.videoId)).toEqual(["aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa3"]);
    expect(a.snap.queue.map((i) => i.addedBy.name)).toEqual(["Alice", "Bob", "Alice"]);
  });

  it("takes titles and durations from YouTube, never from the client", async () => {
    const { client: a } = await Client.joinAndConnect("Alice");
    await a.request({ type: "add", videoId: "aaaaaaaaaa1", title: "Fake title", durationSec: 1 });
    await a.waitFor((r) => r.queue.length === 1, "queued");
    expect(a.snap.queue[0]).toMatchObject({ title: "Song One", durationSec: 190, channel: "Test Channel" });
  });

  it.each([
    ["nonexistent", "zzzzzzzzzzz", /doesn't exist/],
    ["non-embeddable", "notembedded", /outside YouTube/],
    ["live", "livestream1", /Live streams/],
    ["malformed", "short", /isn't a YouTube video/],
  ])("rejects a %s video", async (_label, videoId, reason) => {
    const { client: a } = await Client.joinAndConnect("Alice");
    const res = await a.request({ type: "add", videoId });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(reason);
  });

  it("rejects duplicates that are queued, playing, or just played, naming who added them", async () => {
    const { a, h } = await roomWithHost(["aaaaaaaaaa1", "aaaaaaaaaa2"]);
    await h.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa1", "song 1 playing");
    const { client: b } = await Client.joinAndConnect("Bob");

    expect((await b.request({ type: "add", videoId: "aaaaaaaaaa2" })).message).toBe(
      "That's already in the queue (added by Alice).",
    );
    expect((await b.request({ type: "add", videoId: "aaaaaaaaaa1" })).message).toBe(
      "That's playing right now (added by Alice).",
    );
    h.fire({ type: "playerEvent", itemId: h.snap.nowPlaying!.item.id, event: "ended" });
    await a.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa2", "song 2 playing");
    expect((await b.request({ type: "add", videoId: "aaaaaaaaaa1" })).message).toBe(
      "That just played (added by Alice). It can be added again in 120 min.",
    );
  });

  it("checks duplicates before calling YouTube, to save quota", async () => {
    const { client: a } = await Client.joinAndConnect("Alice");
    await a.request({ type: "add", videoId: "aaaaaaaaaa1" });
    await a.request({ type: "add", videoId: "aaaaaaaaaa1" });
    expect((await fakeYouTubeCalls()).videos).toBe(1);
  });

  it("lets only one of two simultaneous identical adds through", async () => {
    const { client: a } = await Client.joinAndConnect("Alice");
    const { client: b } = await Client.joinAndConnect("Bob");
    // The fake answers this one slowly, so both adds pass the first duplicate check and
    // wait on YouTube at the same time; the check after the lookup must catch the second.
    const results = await Promise.all([
      a.request({ type: "add", videoId: "slowsong001" }),
      b.request({ type: "add", videoId: "slowsong001" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect((await fakeYouTubeCalls()).videos).toBe(2);
    expect(a.snap.queue).toHaveLength(1);
  });

  it("lets people remove only their own songs, and the Host remove any", async () => {
    const { client: a } = await Client.joinAndConnect("Alice");
    const { client: b } = await Client.joinAndConnect("Bob");
    await a.request({ type: "add", videoId: "aaaaaaaaaa1" });
    await a.request({ type: "add", videoId: "aaaaaaaaaa2" });
    await b.waitFor((r) => r.queue.length === 2, "two queued");
    const [first, second] = b.snap.queue;

    const denied = await b.request({ type: "remove", itemId: first.id });
    expect(denied).toEqual({ ok: false, message: "You can only remove songs you added." });
    expect((await a.request({ type: "remove", itemId: first.id })).ok).toBe(true);

    // Host can remove anyone's (song 2 is still queued because nothing starts until a Host
    // claims, which pops song 2 into now playing, so add another).
    await a.request({ type: "add", videoId: "aaaaaaaaaa3" });
    expect((await b.request({ type: "claimHost", pin: PIN })).ok).toBe(true);
    await b.waitFor((r) => r.nowPlaying?.item.id === second.id && r.queue.length === 1, "host started");
    expect((await b.request({ type: "remove", itemId: b.snap.queue[0].id })).ok).toBe(true);
  });

  it("keeps the queue when the Durable Object is evicted", async () => {
    const { user, client: a } = await Client.joinAndConnect("Alice");
    await a.request({ type: "add", videoId: "aaaaaaaaaa1" });
    await a.request({ type: "add", videoId: "aaaaaaaaaa2" });
    closeAll();
    await evictAllDurableObjects();
    const again = await Client.connect(user.token);
    expect(again.snap.queue.map((i) => i.videoId)).toEqual(["aaaaaaaaaa1", "aaaaaaaaaa2"]);
  });

  it("answers garbage messages with a notice and keeps the socket open", async () => {
    const { client: a } = await Client.joinAndConnect("Alice");
    a.sendRaw("{not json");
    await a.waitFor((_r, c) => c.notices.length === 1, "notice");
    expect((await a.request({ type: "add", videoId: "aaaaaaaaaa1" })).ok).toBe(true);
  });
});

describe("host and playback", () => {
  it("holds songs until a Host claims with the right PIN", async () => {
    const { client: a } = await Client.joinAndConnect("Alice");
    await a.request({ type: "add", videoId: "aaaaaaaaaa1" });
    expect(a.snap.nowPlaying).toBeNull();

    const { client: h } = await Client.joinAndConnect("Hank");
    expect(await h.request({ type: "claimHost", pin: "0000" })).toEqual({ ok: false, message: "Wrong PIN." });
    expect((await h.request({ type: "claimHost", pin: PIN })).ok).toBe(true);
    await a.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa1", "playing");
    expect(h.player).toBe(true);
    expect(a.player).toBe(false);
    expect(a.snap.host).toEqual({ name: "Hank", connected: true });
    expect(a.snap.nowPlaying).toMatchObject({ status: "playing", startedAt: null });
  });

  it("advances on 'ended' and ignores stale, duplicate, or non-player events", async () => {
    const { a, h } = await roomWithHost(["aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa3"]);
    await h.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa1", "song 1");
    const song1 = h.snap.nowPlaying!.item.id;

    a.fire({ type: "playerEvent", itemId: song1, event: "ended" }); // not the player
    h.fire({ type: "playerEvent", itemId: "some-other-item", event: "ended" }); // stale id
    await new Promise((r) => setTimeout(r, 100));
    expect(h.snap.nowPlaying!.item.id).toBe(song1);

    h.fire({ type: "playerEvent", itemId: song1, event: "ended" });
    h.fire({ type: "playerEvent", itemId: song1, event: "ended" }); // late duplicate
    await a.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa2", "song 2");
    await new Promise((r) => setTimeout(r, 100));
    expect(a.snap.nowPlaying!.item.videoId).toBe("aaaaaaaaaa2");
    expect(a.snap.queue.map((i) => i.videoId)).toEqual(["aaaaaaaaaa3"]);
  });

  it("skips an unplayable video and tells everyone", async () => {
    const { a, h } = await roomWithHost(["aaaaaaaaaa1", "aaaaaaaaaa2"]);
    await h.waitFor((r) => !!r.nowPlaying, "playing");
    h.fire({ type: "playerEvent", itemId: h.snap.nowPlaying!.item.id, event: "error", errorCode: 150 });
    await a.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa2", "skipped");
    expect(a.notices).toContain("Couldn't play “Song One”, so it was skipped.");
  });

  it("starts a newly added song right away when the Host is idle", async () => {
    const { client: h } = await Client.joinAndConnect("Hank");
    await h.request({ type: "claimHost", pin: PIN });
    await h.request({ type: "add", videoId: "aaaaaaaaaa1" });
    await h.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa1", "started");
  });

  it("pauses and resumes from the same position", async () => {
    const { h } = await roomWithHost(["aaaaaaaaaa1"]);
    await h.waitFor((r) => !!r.nowPlaying, "playing");
    h.fire({ type: "playerEvent", itemId: h.snap.nowPlaying!.item.id, event: "playing", position: 30 });
    await h.waitFor((r) => r.nowPlaying?.startedAt !== null, "position known");
    await h.request({ type: "hostPause" });
    expect(h.snap.nowPlaying).toMatchObject({ status: "paused", pauseReason: "host" });
    expect(h.snap.nowPlaying!.pausedAtPosition).toBeGreaterThanOrEqual(30);
    await h.request({ type: "hostResume" });
    const np = h.snap.nowPlaying!;
    expect(np.status).toBe("playing");
    expect(np.pauseReason).toBeUndefined();
    expect((h.snap.serverTime - np.startedAt!) / 1000).toBeCloseTo(30, 0);
  });

  it("shows a background pause when the Host's phone locks", async () => {
    const { a, h } = await roomWithHost(["aaaaaaaaaa1"]);
    await h.waitFor((r) => !!r.nowPlaying, "playing");
    h.fire({ type: "playerEvent", itemId: h.snap.nowPlaying!.item.id, event: "backgrounded", position: 12 });
    await a.waitFor((r) => r.nowPlaying?.status === "paused", "paused");
    expect(a.snap.nowPlaying).toMatchObject({ pauseReason: "background", pausedAtPosition: 12 });
  });

  it("waits for the Host after a disconnect and resumes where the player was", async () => {
    const { a, h, hank } = await roomWithHost(["aaaaaaaaaa1"]);
    await h.waitFor((r) => !!r.nowPlaying, "playing");
    const itemId = h.snap.nowPlaying!.item.id;
    h.close();
    await a.waitFor((r) => r.nowPlaying?.status === "waiting-for-host" && r.host?.connected === false, "waiting");

    const h2 = await Client.connect(hank.token);
    expect(h2.player).toBe(false); // a reconnecting tab must ask
    const res = await h2.request({ type: "resumeHost", player: { itemId, state: "playing", position: 45 } });
    expect(res.ok).toBe(true);
    expect(h2.player).toBe(true);
    const np = h2.snap.nowPlaying!;
    expect(np.status).toBe("playing");
    expect((h2.snap.serverTime - np.startedAt!) / 1000).toBeCloseTo(45, 0);

    // A reload (player lost) restarts the current song from the top.
    await h2.request({ type: "resumeHost", player: null });
    expect(h2.snap.nowPlaying).toMatchObject({ status: "playing", startedAt: null, pausedAtPosition: 0 });
  });

  it("hands over on takeover: old Host is demoted, told, and can't resume", async () => {
    const { h } = await roomWithHost(["aaaaaaaaaa1"]);
    const { client: c } = await Client.joinAndConnect("Cara");
    expect((await c.request({ type: "claimHost", pin: PIN })).ok).toBe(true);
    await h.waitFor((_r, cl) => !cl.player, "old host demoted");
    expect(c.player).toBe(true);
    expect(h.notices).toContain("Cara took over as Host.");
    expect(await h.request({ type: "resumeHost", player: null })).toEqual({ ok: false, message: "Cara is the Host now." });
    // Old Host's player events no longer count.
    const before = c.snap.nowPlaying!.item.id;
    h.fire({ type: "playerEvent", itemId: before, event: "ended" });
    await new Promise((r) => setTimeout(r, 100));
    expect(c.snap.nowPlaying!.item.id).toBe(before);
  });

  it("only lets the Host use Host controls", async () => {
    const { a } = await roomWithHost(["aaaaaaaaaa1"]);
    for (const type of ["hostSkip", "hostPause", "hostResume"] as const) {
      expect((await a.request({ type })).message).toBe("Only the Host can do that.");
    }
    expect((await a.request({ type: "releaseHost" })).ok).toBe(false);
  });

  it("locks out repeated wrong PINs", async () => {
    const { client: a } = await Client.joinAndConnect("Alice");
    for (let i = 0; i < 10; i++) await a.request({ type: "claimHost", pin: `bad${i}` });
    const res = await a.request({ type: "claimHost", pin: PIN });
    expect(res.message).toMatch(/Too many wrong attempts/);
  });
});

describe("vote to skip", () => {
  it("needs a majority of the people connected", async () => {
    const { a, h } = await roomWithHost(["aaaaaaaaaa1", "aaaaaaaaaa2"]);
    const { client: c } = await Client.joinAndConnect("Cara");
    await a.waitFor((r) => r.members.length === 3 && !!r.nowPlaying, "3 people");
    expect(a.snap.skip).toEqual({ voters: [], needed: 2 });

    await a.request({ type: "voteSkip" });
    expect(a.snap.nowPlaying!.item.videoId).toBe("aaaaaaaaaa1");
    const res = await c.request({ type: "voteSkip" });
    expect(res.message).toBe("Skipped “Song One”.");
    await h.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa2", "skipped");
    expect(h.snap.skip.voters).toEqual([]); // reset for the new song
    expect(h.notices).toContain("Skipped “Song One” by vote.");
  });

  it("drops a vote when the voter leaves", async () => {
    const { a } = await roomWithHost(["aaaaaaaaaa1"]);
    const { client: c } = await Client.joinAndConnect("Cara");
    await c.request({ type: "voteSkip" });
    expect(a.snap.skip.voters).toHaveLength(1);
    c.close();
    await a.waitFor((r) => r.skip.voters.length === 0 && r.skip.needed === 2, "vote dropped");
    expect(a.snap.nowPlaying!.item.videoId).toBe("aaaaaaaaaa1");
  });

  it("doesn't bring a vote back when the voter reconnects", async () => {
    const { a } = await roomWithHost(["aaaaaaaaaa1"]);
    const { user: cara, client: c } = await Client.joinAndConnect("Cara");
    await Client.joinAndConnect("Dev");
    await c.request({ type: "voteSkip" });
    c.close();
    await a.waitFor((r) => r.members.length === 3, "cara left");
    await Client.connect(cara.token);
    await a.waitFor((r) => r.members.length === 4, "cara back");
    expect(a.snap.skip.voters).toEqual([]);
  });

  it("skips when someone leaving lowers the bar mid-vote", async () => {
    const { a, h } = await roomWithHost(["aaaaaaaaaa1", "aaaaaaaaaa2"]);
    const { client: c } = await Client.joinAndConnect("Cara");
    const { client: d } = await Client.joinAndConnect("Dev");
    await a.waitFor((r) => r.members.length === 4, "4 people");
    expect(a.snap.skip.needed).toBe(3);
    await a.request({ type: "voteSkip" });
    await c.request({ type: "voteSkip" });
    expect(a.snap.nowPlaying!.item.videoId).toBe("aaaaaaaaaa1");
    d.close(); // 3 people now need 2, and 2 have voted
    await h.waitFor((r) => r.nowPlaying?.item.videoId === "aaaaaaaaaa2", "skipped by departure");
  });

  it("counts one vote per person across tabs and supports undo", async () => {
    const { a, alice } = await roomWithHost(["aaaaaaaaaa1"]);
    await Client.joinAndConnect("Cara");
    const a2 = await Client.connect(alice.token);
    await a.request({ type: "voteSkip" });
    await a2.request({ type: "voteSkip" });
    expect(a.snap.skip.voters).toEqual([alice.sessionId]);
    await a.request({ type: "unvoteSkip" });
    expect(a.snap.skip.voters).toEqual([]);
  });
});

describe("removing people", () => {
  it("removes the person, their songs and vote, and refuses their saved login", async () => {
    const { h, a } = await roomWithHost(["aaaaaaaaaa1"]);
    const { user: bob, client: b } = await Client.joinAndConnect("Bob");
    await b.request({ type: "add", videoId: "aaaaaaaaaa2" });
    await b.request({ type: "add", videoId: "aaaaaaaaaa3" });
    await b.request({ type: "voteSkip" });

    expect(await a.request({ type: "kick", sessionId: bob.sessionId })).toEqual({
      ok: false,
      message: "Only the Host can remove people.",
    });
    const res = await h.request({ type: "kick", sessionId: bob.sessionId });
    expect(res).toEqual({ ok: true, message: "Removed Bob and their 2 songs." });
    await b.waitFor((_r, c) => c.removed !== null, "removed message");
    expect(b.removed).toBe("The Host removed you from the room.");
    await h.waitFor((r) => r.members.every((m) => m.name !== "Bob"), "bob gone");
    expect(h.snap.queue).toEqual([]);
    expect(h.snap.skip.voters).toEqual([]);

    const again = await Client.connect(bob.token);
    expect(again.closeCode).toBe(4002);
    expect((await search(bob.token, "anything")).status).toBe(401);
    // They can come back with the password.
    await Client.joinAndConnect("Bob");
  });

  it("won't let the Host remove themselves", async () => {
    const { h, hank } = await roomWithHost([]);
    expect((await h.request({ type: "kick", sessionId: hank.sessionId })).ok).toBe(false);
  });
});

describe("search", () => {
  it("requires a valid token and a sensible query", async () => {
    expect((await search("", "songs")).status).toBe(401);
    const { token } = await join("Alice");
    expect(await (await search(token, "   ")).json()).toMatchObject({ ok: false, reason: "invalid" });
    expect(await (await search(token, "x".repeat(101))).json()).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("returns only playable videos, with durations", async () => {
    const { token } = await join("Alice");
    const body = (await (await search(token, "workout")).json()) as { ok: boolean; results: { videoId: string; durationSec: number }[] };
    expect(body.ok).toBe(true);
    expect(body.results.map((r) => r.videoId)).toEqual(["aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa3"]);
    expect(body.results.map((r) => r.durationSec)).toEqual([190, 240, 150]);
  });

  it("caches by normalized query", async () => {
    const { token } = await join("Alice");
    await search(token, "Eye of the Tiger");
    await search(token, "  eye OF   the tiger ");
    expect((await fakeYouTubeCalls()).search).toBe(1);
  });

  it("stops calling YouTube once the quota is used up", async () => {
    const { token } = await join("Alice");
    const first = await (await search(token, "quota please")).json();
    expect(first).toEqual({ ok: false, reason: "quota", message: "Search is used up for today. Paste a YouTube link instead." });
    const second = await (await search(token, "something else")).json();
    expect(second).toMatchObject({ ok: false, reason: "quota" });
    expect((await fakeYouTubeCalls()).search).toBe(1);
  });

  it("blocks search after an add runs into the quota (same daily quota)", async () => {
    const { user, client: a } = await Client.joinAndConnect("Alice");
    const add = await a.request({ type: "add", videoId: "quotaquota1" });
    expect(add.message).toMatch(/daily limit/);
    expect(await (await search(user.token, "workout")).json()).toMatchObject({ reason: "quota" });
    expect((await fakeYouTubeCalls()).search).toBe(0);
  });

  it("limits each person to 30 uncached searches an hour", async () => {
    const { token } = await join("Alice");
    for (let i = 0; i < 30; i++) {
      expect(await (await search(token, `query ${i}`)).json()).toMatchObject({ ok: true });
    }
    expect(await (await search(token, "one more")).json()).toMatchObject({ ok: false, reason: "rate" });
    // Cached queries still work, and other people aren't affected.
    expect(await (await search(token, "query 0")).json()).toMatchObject({ ok: true });
    const { token: bobToken } = await join("Bob");
    expect(await (await search(bobToken, "one more")).json()).toMatchObject({ ok: true });
  });
});
