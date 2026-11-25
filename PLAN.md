# GymMusic — shared gym music queue

## What this is

A small website for a workplace gym. One person (the **Host**) has their phone paired to a
Bluetooth speaker and plays music through the site. Everyone else opens the same site on their
own phone, enters a name and a shared password, and adds YouTube songs to a shared queue.
Only the Host's device makes sound; every other device is a remote control for the queue.

Expected scale: one room, roughly 2–15 people at a time, a few sessions a day. Optimise for
simplicity and reliability on phones, not for scale.

## Decisions already made (do not reopen)

| Topic | Decision |
|---|---|
| Music source | YouTube, via the official IFrame Player API on the Host's browser |
| Host device | A phone (iOS or Android). Design for mobile browser constraints first |
| Rooms | One permanent room. No room creation, no room codes |
| Access | Free-text display name + one shared room password. Separate Host PIN to become Host |
| Queue order | First come, first served. No reordering, no voting on order |
| Skipping | Vote to skip; Host can always skip immediately |
| Removing | A person can remove their own queued songs; Host can remove any |
| Adding songs | In-app search (YouTube Data API) plus paste-a-link |
| Guardrails | No duplicates. No length cap, no per-person cap |
| Empty queue | Silence until someone adds a song |
| Hosting | Cloudflare (Workers + Durable Objects), on one of the owner's existing domains |

## Architecture

One Cloudflare Worker project:

- **Static assets**: the single-page frontend, served by Workers static assets.
- **Worker API**: `POST /api/join`, `GET /api/search`, `GET /api/ws` (WebSocket upgrade).
- **One Durable Object (`Room`)**, a single fixed instance (`idFromName("gym")`), SQLite-backed
  (required for the free plan), using the **WebSocket Hibernation API** so idle connections cost
  nothing. It owns all room state and is the single source of truth.

No other storage products are needed. Persist queue, now-playing, and recent history in the
Durable Object's storage so a Worker restart or Host reconnect does not lose the queue.

Suggested stack: TypeScript throughout, Vite + React for the frontend, Wrangler for dev and
deploy, Vitest with `@cloudflare/vitest-pool-workers` for the Durable Object logic. The frontend
framework is the implementer's call if there is a good reason to differ; keep it lightweight.

### Secrets and config

Set with `wrangler secret put` (never committed):

- `ROOM_PASSWORD` — shared password the owner gives coworkers
- `HOST_PIN` — lets someone claim the Host role
- `TOKEN_SECRET` — random string for signing session tokens
- `YOUTUBE_API_KEY` — Google Cloud key with YouTube Data API v3 enabled

Plain constants in one config file: duplicate window (120 min), search cache TTL (7 days),
history length (50), skip-vote rule (below).

## Auth and sessions

- `POST /api/join` with `{name, password}`. Compare the password in constant time. On success
  return a signed token (HMAC-SHA256) carrying `{sessionId, name, issuedAt}`. Derive the signing
  key from `TOKEN_SECRET` + `ROOM_PASSWORD` so changing the password logs everyone out.
- The client keeps the token in `localStorage` and so stays joined across visits.
- Names are free text (trim, 1–24 chars). Identity is the `sessionId`, so duplicate names are
  allowed and harmless.
- Rate-limit failed password and PIN attempts per IP (e.g. 10 failures per 10 minutes), tracked
  in the Durable Object.
- The WebSocket and `/api/search` both require a valid token.
- **Becoming Host**: a joined user sends the Host PIN over the socket. Only one Host at a time;
  a new successful claim takes over and the previous Host's page drops back to a normal
  listener and stops its player. The Host can also release the role.

## Room state and realtime protocol

State held by the `Room` object:

- `nowPlaying`: queue item or null, plus `status` (`playing` | `paused` | `waiting-for-host`)
  and `startedAt` / `pausedAtPosition` so clients can draw a progress bar without heartbeats
- `queue`: ordered list of items `{id, videoId, title, channel, durationSec, thumbnailUrl,
  addedBy: {sessionId, name}, addedAt}`
- `history`: last 50 finished items with finish time (used for the duplicate rule)
- `members`: currently connected sessions (name, isHost)
- `skipVotes`: set of sessionIds for the current song

The state is small, so after any change broadcast the full snapshot to every socket rather than
diffing. Client → server messages:

| Message | Who | Effect |
|---|---|---|
| `add {videoId}` | anyone | Validate (below), append to queue. If nothing is playing and a Host is connected, start it |
| `remove {itemId}` | adder or Host | Remove from queue |
| `voteSkip` / `unvoteSkip` | anyone | Toggle vote on the current song; skip when threshold is met |
| `claimHost {pin}` / `releaseHost` | anyone / Host | Change Host |
| `hostSkip`, `hostPause`, `hostResume` | Host | Direct control |
| `playerEvent {itemId, type}` | Host | `ended`, `error`, `playing`, `paused` reported from the player |

Rules:

- **The server advances the queue**, not the Host client. On `playerEvent ended` (or a skip),
  the server moves the item to history, pops the next one, clears skip votes, and broadcasts.
  Every `playerEvent` carries the `itemId` it refers to; ignore events for an item that is no
  longer current, so duplicate or late events cannot skip two songs.
- **Vote to skip**: with `n` connected people (Host included), a skip needs
  `floor(n/2) + 1` votes — 1 of 1, 2 of 2, 2 of 3, 3 of 4. Votes reset on every song change, and
  a vote is dropped when its voter disconnects (re-check the threshold when `n` changes).
- **Host disconnects**: keep the queue, set status to `waiting-for-host`, show that to everyone.
  When a Host (re)connects, resume the current song from the start.
- **Player errors**: on YouTube error codes 100, 101, 150 (removed or embedding blocked) and
  2 / 5, auto-skip to the next item and show a brief "couldn't play X" notice to everyone.

## Adding songs

**Validation on every add** (server-side, before the item enters the queue): call
`videos.list` (`part=snippet,contentDetails,status`, costs 1 quota unit) to get title, channel,
duration, thumbnail, and to reject videos that are missing, not embeddable, or live streams.
Never trust titles or durations sent by the client.

**No-duplicates rule**: reject a `videoId` that is currently playing, already in the queue, or
finished within the last 120 minutes. Tell the user why and who added it.

**Search** (`GET /api/search?q=`): proxies `search.list` with `type=video`,
`videoEmbeddable=true`, about 10 results. Each search costs 100 quota units against a default
10,000/day, so roughly 100 uncached searches a day (verify current costs in Google's docs).
Therefore:

- Search only on submit — no search-as-you-type.
- Cache results by normalised query (lowercase, collapsed whitespace) for 7 days.
- When the quota is exhausted, return a clear state and have the UI say "Search is used up for
  today — paste a YouTube link instead".

**Paste a link**: accept `youtube.com/watch?v=`, `youtu.be/`, `m.youtube.com`,
`music.youtube.com`, `/shorts/`, and `/embed/` URLs, ignoring playlist and timestamp
parameters. A bare 11-character video ID is also accepted. The same input box can handle both:
if the text parses as a link, add it; otherwise search.

## Host playback on a phone

This is the riskiest part of the project; build and test it on real phones early.

- Mobile browsers block audio that isn't started by a tap. The Host page shows a big
  **"Start playing"** button; that tap creates the single `YT.Player` and starts playback.
  Reuse that one player instance for the whole session and change songs with `loadVideoById`,
  which keeps the autoplay permission. Never destroy and recreate the player between songs.
- Set `playsinline: 1` so iOS does not go fullscreen.
- Playback stops if the phone locks or the browser goes to the background. Request a screen
  **Wake Lock** while hosting and re-request it on `visibilitychange`. Show the Host a plain
  notice: keep this page open and the screen on; plugging in is a good idea.
- If the player ends up paused or the page hidden unexpectedly, report it so everyone sees
  "Host paused" rather than a frozen progress bar, and give the Host a one-tap resume.
- Keep the YouTube player visible on the Host page at 200×200 px or larger, with its normal
  controls — do not hide it or strip its branding (YouTube API terms).
- Ads: the embedded player may show ads. If the Host's browser is signed into a YouTube Premium
  account they are generally not shown. Document this as an optional Host setup tip; build
  nothing for it. An ad simply delays the `ended` event, which the design already tolerates.
- Volume is controlled by the phone and speaker, not the app.

## Screens

Mobile-first, one page, usable one-handed between sets. Large tap targets, dark theme.

1. **Join**: name, password, Join button. Skipped when a valid token is stored.
2. **Room** (everyone):
   - Now playing: thumbnail, title, who added it, progress bar, "Vote to skip" button showing
     `votes / needed`
   - Queue: list in play order with who added each; remove button on your own items
   - Add: one input for search text or a pasted link, results list with one-tap add
   - Header: who's connected, connection status, "Become Host" (asks for PIN), leave
3. **Host mode** (same page, extra section): the YouTube player, Start/Pause/Skip buttons,
   remove on every queue item, the keep-screen-on notice, "Stop hosting".

Handle reconnects quietly: auto-reconnect the socket with backoff and re-sync from the snapshot.

## Build order

1. Scaffold: Worker + static assets + `Room` Durable Object, `git init`, Wrangler config with
   the SQLite migration, local dev working.
2. Join flow, tokens, WebSocket with snapshot broadcast, member list.
3. Queue: add by link with server validation, remove, duplicate rule, persistence.
4. Host: PIN claim, YouTube player, server-driven advance, error auto-skip, pause/resume.
   **Test on a real iPhone and a real Android phone before continuing.**
5. Vote to skip.
6. Search with caching and quota-exhausted fallback.
7. UI polish, reconnect handling, rate limiting.
8. Tests for the Durable Object logic: FCFS order, duplicate rule, skip threshold including
   members leaving mid-vote, stale `playerEvent` ignored, Host takeover, Host disconnect.
9. README covering setup, secrets, deploy, and a short "how to host" guide for coworkers.

## Needs the owner

The implementer should build and test locally with placeholder secrets, then stop and ask for:

- A YouTube Data API v3 key (Google Cloud console → new project → enable the API → API key)
- The room password and Host PIN to use
- Which domain/subdomain to deploy to (e.g. `gym.<their-domain>`), and a Wrangler login
- Confirmation before the first production deploy

## Out of scope for v1

Multiple rooms, per-person accounts or passwords, queue reordering or upvoting, per-person
caps, song-length limits, fallback playlists or autoplay when the queue is empty, Spotify or
other sources, chat, playback on anyone's device other than the Host's.
