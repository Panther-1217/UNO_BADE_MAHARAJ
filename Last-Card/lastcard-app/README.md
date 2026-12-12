# Last Card

A multiplayer Uno-style card game. Create a room, send the code or invite link to friends, and play in real time with chat. **No accounts, no sign-in, no email.**

- 2–10 players per room, plus a practice mode against 3 bots
- The server owns the game: each player receives only their own hand, and every move is validated server-side
- Refreshing or a dropped connection rejoins the same seat with the same hand
- Offline players' turns are skipped automatically after 25 seconds; if the host leaves, another player becomes host
- Room chat with quick replies

## Run it locally

```bash
npm install
npm start          # http://localhost:3000
npm test           # end-to-end multiplayer test (3 simulated players, 5 rounds)
```

**Same Wi-Fi:** friends can open `http://<your-computer's-local-IP>:3000` (find it with `ipconfig` on Windows or `ipconfig getifaddr en0` on macOS).

**Quick internet play without deploying:** run `npx cloudflared tunnel --url http://localhost:3000` (or `ngrok http 3000`) and share the https URL it prints. It works while your computer is on.

## Deploy it (free options)

This app needs a host that runs a **long-lived Node server with WebSockets**. Vercel and Netlify serverless functions will **not** work; use one of these:

| Host | Steps | Notes |
|---|---|---|
| **Render** | Push to GitHub → New → Web Service → pick repo. Build: `npm install`, Start: `npm start` | Free tier sleeps after ~15 min idle; first visit then takes ~30–60 s to wake |
| **Railway** | New Project → Deploy from GitHub repo | Auto-detects Node; small monthly free credit |
| **Fly.io** | `fly launch` then `fly deploy` | Set `min_machines_running = 1` to avoid cold starts |
| **Any VPS** | `npm install && PORT=80 npm start` (use pm2 / systemd to keep it running) | Full control |

The server reads `PORT` from the environment, so no configuration is needed on these platforms.

## How rooms work

1. Open the site, type your name, press **Create a room**.
2. Share the 5-letter code, or press **Copy invite link** (`https://your-site/#CODE` opens with the code pre-filled).
3. Friends type their name and press **Join room**. The host presses **Deal the cards**.

## Limits to know

- **State is in memory.** Restarting or redeploying the server ends all running games. Rooms nobody has been in for 30 minutes are deleted. For persistence across restarts, store `rooms` in Redis.
- **One server instance only.** Scaling to multiple instances needs the Socket.IO Redis adapter plus shared room state.
- Players are identified by a random token in their browser's localStorage. Clearing site data, or switching browser, makes you a new player.

## Files

```
server.js            Express + Socket.IO server, rooms, chat, reconnects, auto-skip
public/engine.js     Game rules (shared by server and browser)
public/index.html    The whole client UI
test/                End-to-end test
```

## Rules implemented

Official rules: match colour or number/symbol. If you can't play, draw one card; you may play that card immediately or keep it. No stacking of +2/+4. Wild +4 is only allowed when you hold no card of the current colour (no challenge rule). Call "Last card!" before playing your second-to-last card, or any player can catch you for +2 until the next player moves. The round winner scores the cards left in opponents' hands (number = face value, action = 20, wild = 50).
