# Gym Music

A shared music queue for the office gym. One person, the **Host**, connects their phone to the Bluetooth speaker and plays music through the site. Everyone else opens the same site on their own phone and adds YouTube songs to a shared queue. Only the Host's phone makes sound. Everyone else's phone works as a remote control.

- **Joining:** enter your name and the room password.
- **Adding songs:** search, or paste a YouTube link. Songs play first come, first served, and the same song can't be queued twice or replayed within 2 hours.
- **Removing and skipping:** you can remove your own songs. Anyone can vote to skip; a skip needs more than half of the people connected.
- **Host controls:** the Host can pause, skip, remove any song, and remove people from the room.

---

## How to host (for coworkers)

1. Pair your phone with the gym speaker over Bluetooth.
2. Open the site, join, and tap **Become Host** at the bottom. Enter the Host PIN.
3. Tap **▶ Start playing**. Phones won't play sound until you tap once. After that, songs play one after another by themselves.
4. **Keep the page open with the screen on.** Plugging the phone in is a good idea.

**On an iPhone,** the music stops if you lock the phone or switch to another app. Everyone else sees "Paused: Host's phone is locked or in another app". When you come back, tap **▶ Resume**. To avoid it:
- Set **Settings › Display & Brightness › Auto-Lock** to **Never** while hosting (and back afterwards). Low Power Mode can override the site's own request to keep the screen on.
- Or use **Guided Access** (Settings › Accessibility › Guided Access) to keep the phone in Safari. Triple-click the side button to start or stop it.
- Or keep a spare phone or iPad plugged in next to the speaker as the Host device.

**Other things to know**
- **Volume** is set on your phone and the speaker, not in the app.
- **Ads:** YouTube may play an ad before a song. If your browser is signed in to a YouTube Premium account, you usually won't get ads.
- **"Couldn't play … so it was skipped"** means the video's owner blocked playback outside YouTube. Nothing is broken; the next song plays.
- **Removing people:** tap **Remove** next to their name in the member list. They're sent back to the join screen, and their queued songs are dropped. They *can* rejoin with the room password, so if someone keeps coming back, ask the site owner to change the password.
- **Done hosting?** Tap **Stop**, or let someone else tap **Take over** with the PIN.

---

## Running it yourself

### What you need

- [Bun](https://bun.sh) (installs dependencies and runs scripts)
- A Cloudflare account (free plan is fine) for deploying
- A YouTube Data API v3 key (see below)

### Get a YouTube API key

1. Go to the [Google Cloud console](https://console.cloud.google.com/) and create a project.
2. Open **APIs & Services › Library**, find **YouTube Data API v3**, and enable it.
3. Open **APIs & Services › Credentials › Create credentials › API key**.
4. Optional but recommended: restrict the key to the YouTube Data API v3.

The free quota is 10,000 units a day:

| Action | Cost | Notes |
|---|---|---|
| Adding a song (link or search result) | 1 unit | Every add is checked with YouTube |
| A new search | about 101 units | About 95 a day for the whole room |
| Repeating a search | free | Results are cached for 7 days |

Each person can run up to 30 new searches an hour. When the daily quota runs out, search tells people to paste links instead, and comes back at midnight Pacific time.

### Local development

```sh
bun install
cp .dev.vars.example .dev.vars   # then fill in the values
bun run dev
```

`.dev.vars` holds your local secrets. Git ignores it.

| Variable | What it is |
|---|---|
| `ROOM_PASSWORD` | The shared password everyone uses to join |
| `HOST_PIN` | Lets someone become Host |
| `TOKEN_SECRET` | A long random string for signing logins, e.g. `openssl rand -base64 32` |
| `YOUTUBE_API_KEY` | Your YouTube Data API v3 key |

**Testing on a phone:** phones need HTTPS for some features, like keeping the screen awake. A free Cloudflare quick tunnel gives you an HTTPS link:

```sh
bun run dev                                   # note the port, usually 5173
cloudflared tunnel --url http://localhost:5173
```

Open the `https://….trycloudflare.com` link it prints on your phone.

### Scripts

| Command | What it does |
|---|---|
| `bun run dev` | Runs the site and the Worker locally with hot reload |
| `bun run test` | Runs all tests: unit tests, plus Worker and Durable Object tests against a fake YouTube |
| `bun run typecheck` | TypeScript checks for the browser and Worker code |
| `bun run build` | Production build into `dist/` |
| `bun run deploy` | Builds and deploys to Cloudflare |
| `bun run cf-typegen` | Regenerates `worker-configuration.d.ts` after changing `wrangler.jsonc` |

### Deploying to Cloudflare

1. Log in: `bunx wrangler login`
2. Set the four secrets for production. Each command prompts for the value:
   ```sh
   bunx wrangler secret put ROOM_PASSWORD
   bunx wrangler secret put HOST_PIN
   bunx wrangler secret put TOKEN_SECRET
   bunx wrangler secret put YOUTUBE_API_KEY
   ```
3. Deploy: `bun run deploy`. The site comes up at `https://gymmusic.<your-subdomain>.workers.dev`.
4. Optional, to use your own domain: the domain must already be on Cloudflare. Add this to `wrangler.jsonc` and deploy again:
   ```jsonc
   "routes": [{ "pattern": "gym.example.com", "custom_domain": true }]
   ```

### Running the room

- **Change the room password** with `bunx wrangler secret put ROOM_PASSWORD`. This logs **everyone** out, because logins are signed with a key that includes the password. It's how to keep out someone who was removed.
- **Change the Host PIN** with `bunx wrangler secret put HOST_PIN`. The current Host stays Host.
- **Tune the rules** in `worker/config.ts`: the duplicate window (120 min), search cache length, searches per person, history length, and the skip-vote rule.
- **Wrong guesses:** 10 wrong passwords or PINs from one IP address within 10 minutes locks that address out for the rest of the 10 minutes. At a workplace, everyone may share one IP address, so a run of wrong guesses can briefly lock everyone out.

---

## How it works

```
 phones ──WebSocket──▶ Worker ──▶ Room (one Durable Object, SQLite)
   │                     │              ├─ queue, now playing, history
   │                     │              ├─ who's connected, Host, skip votes
   │                     └─ /api/join, /api/search ──▶ YouTube Data API
   └─ Host's phone: YouTube IFrame player ── reports playing / paused / ended
```

- **One Worker** serves the React frontend and a small API.
- **One Durable Object, `Room`,** holds all state in SQLite and talks to every phone over WebSockets, using the hibernation API so idle connections cost nothing. After any change it sends the whole room state to everyone.
- **The server decides what plays.** The Host's player follows the server and reports what it actually does. Every report names the song it's about, so a late or duplicate "ended" can't skip two songs.
- **Logins** are tokens signed with HMAC. Removed people are refused by the Room even though their token is still validly signed.

### Project layout

```
shared/        Types and link parsing used by both the browser and the Worker
worker/        Worker entry (index.ts), Room Durable Object, YouTube API, rules
src/           React frontend
src/host/      Host-only: YouTube player, wake lock
test/          Unit tests (Node)
test/worker/   Worker and Durable Object tests, with a fake YouTube (fake-youtube.js)
PLAN.md        The original design plan
```
