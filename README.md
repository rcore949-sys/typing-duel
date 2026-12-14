# Typing Duel

Race real people through the same passage, live. One Node.js server serves the page, runs the WebSocket lobby and saves everyone's records.

## Features
- Register a unique name on your first visit
- Tap Short, Medium or Long to say you are up for it. Everyone sees your challenge, players click it, and you accept the one you want
- **Live now**: every match in progress is listed, headlined by the players, with a Watch button for spectators
- **Group race**: host a room, share the link, wait until everyone is in, press Start (2 to 8 players, unranked)
- Passage banks of 8 passages per length
- **Points**: a win earns 20 + WPM/4 + a streak bonus (+4 per win in a row after the first, max +20). A loss costs 10. More than 5 races against the same opponent in an hour stops counting
- Records: wins, losses, win rate, win streak, best streak, top speed and an Unbeaten badge
- Leaderboard sorted by Points, Fastest, Most wins or Best streak
- Invite links, rematches, speed graph, sound, forfeits when leaving a live race

## Run locally
    npm install
    npm start
Open http://localhost:8080 in two browser windows (use a private window for the second one).
Without `DATABASE_URL`, records are saved to `data/players.json`.

## Keep records forever (free Postgres)
Render's free disk is wiped on every deploy and restart, so give the app a database:
1. Create a free Postgres database (for example on neon.tech) and copy its connection string.
2. In Render: your service, Environment, add `DATABASE_URL` with that string, then save.
The app creates its table on first start. If `DATABASE_URL` is set but the database cannot be reached, the app refuses to start rather than silently losing records.

## Deploy on Render
- Build command: npm install
- Start command: npm start
- Health check path: /health
