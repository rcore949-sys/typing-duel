# Typing Duel

Race a real opponent through the same passage, live. One Node.js server serves the page, runs the WebSocket lobby and saves everyone's records, so there is only one thing to deploy.

## Features
- First visit: register a unique name (saved in the browser, records saved on the server)
- Tap Short, Medium or Long to say you are up for it. Everyone sees your challenge on the board
- Players click your challenge, you see who clicked it and accept the one you want. The duel starts
- Records per player: wins, losses, win rate, current win streak, best streak, top speed and an Unbeaten badge
- Leaderboard: Fastest, Most wins and Best streak
- Invite a friend with a link, rematches with a running series score, speed graph, sound, live ping
- Leaving a live race counts as a forfeit. Server-side checks ignore impossible typing speeds

## Run locally
    npm install
    npm start
Open http://localhost:8080 in two browser windows (use a private window for the second one, so it gets its own name).

## Where records are stored
Players and records are saved to `data/players.json` (set `DATA_DIR` to change the folder). On Render's free plan the disk is wiped when the service restarts or redeploys, so records reset. To keep them, attach a Render persistent disk and set `DATA_DIR` to its mount path, or move the store to a database.

## Deploy on Render
- Build command: npm install
- Start command: npm start
- Health check path: /health

The free plan sleeps after 15 minutes without traffic, so the first visit can take up to a minute to wake the server.
