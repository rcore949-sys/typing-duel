# Typing Duel

Race one real opponent through the same passage, live. One Node.js server serves the page and runs the WebSocket matchmaking, so there is only one thing to deploy.

## Features
- Find an opponent (matched by passage length) or challenge a friend with an invite link
- Short, Medium and Long passages
- Rematch with a running series score
- Result screen with WPM, accuracy, time, a speed-over-time graph and a saved personal best
- Sound effects with a mute switch, live ping and online-player count
- Server-side checks so impossible typing speeds are ignored

## Run locally
    npm install
    npm start
Open http://localhost:8080 in two browser tabs.

## Deploy on Render (free)
- Build command: npm install
- Start command: npm start
- Health check path: /health

The free plan sleeps after 15 minutes without traffic, so the first visit can take up to a minute to wake the server.
