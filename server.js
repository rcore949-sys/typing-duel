const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;

// ---------- Passages ----------
const TEXTS = {
  short: [
    "Lanterns flickered along the harbor wall as the tide pulled the last fishing boats toward the open sea.",
    "Brew the coffee strong, keep the playlist loud, and let your fingers find the rhythm before the clock starts.",
    "Every great engine begins as a rough sketch on a crumpled napkin and one stubborn idea.",
    "Rain tapped the window while she typed her way through the final chapter of the night.",
  ],
  medium: [
    "The mountain train climbed slowly through the clouds, carrying farmers, students and a violin player who practiced the same gentle melody until every passenger knew it by heart.",
    "Speed is just accuracy that has learned to relax. Slow down enough to hit every key cleanly, and the pace will rise on its own without any extra effort.",
    "At midnight the city market turned into a river of lamps, where vendors traded spices, secrets and stories with anyone patient enough to stop and listen.",
    "A good duel is decided in the first ten seconds, when nerves settle, hands warm up and the passage stops looking like a wall and starts looking like a path.",
  ],
  long: [
    "When the power went out, the whole street gathered on the steps with candles and thermoses. Someone told a story about a lighthouse keeper who never missed a night, and by the time the lights flickered back, nobody wanted to go inside because the dark had become the best part of the evening.",
    "Learning to type fast is a lot like learning to ride a bicycle downhill. At first every wobble feels dangerous, so you grip too tightly and slow down. Then one day you loosen your shoulders, trust your hands, and discover that the speed you were afraid of was the easiest part all along.",
    "The old library had a rule that every visitor must whisper, and over the years the whispering built its own strange music. Pages turned like soft rain, chairs creaked in careful rhythm, and a stray cough echoed for a full minute before dissolving among the tall shelves of forgotten maps.",
    "Great teams are built from small habits repeated without drama: checking the work twice, sharing the credit generously, and admitting mistakes before anyone else has to point them out. None of it looks impressive on a single day, but across a year it is the difference between luck and mastery.",
  ],
};
const LENGTHS = Object.keys(TEXTS);

// ---------- HTTP: serves the game page ----------
const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  if (url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("ok");
  }
  if (url === "/" || url === "/index.html") {
    fs.readFile(path.join(__dirname, "public", "index.html"), (err, data) => {
      if (err) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        return res.end("Could not load the game page.");
      }
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(data);
    });
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

// ---------- WebSocket: matchmaking and racing ----------
const wss = new WebSocketServer({ server, maxPayload: 2048 });
const rooms = new Map(); // code -> room
const queues = { short: null, medium: null, long: null }; // one waiting player per length

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_CHARS_PER_SECOND = 30; // ~360 WPM, above any human record

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function cleanName(name) {
  const n = String(name || "").replace(/[<>&"']/g, "").trim().slice(0, 16);
  return n || "Player";
}

function cleanLength(len) {
  return LENGTHS.includes(len) ? len : "medium";
}

function newRoom(length) {
  const room = { code: makeCode(), players: [], state: "waiting", length, round: 0, rematch: new Set(), text: "", startAt: 0 };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room, ws) {
  room.players.push(ws);
  ws.room = room;
  ws.wins = 0;
  ws.progress = 0;
}

function leaveCurrent(ws) {
  for (const k of LENGTHS) if (queues[k] === ws) queues[k] = null;
  const room = ws.room;
  if (!room) return;
  room.players = room.players.filter((p) => p !== ws);
  ws.room = null;
  for (const other of room.players) {
    other.room = null;
    send(other, { type: "opponent_left" });
  }
  rooms.delete(room.code);
}

function startRound(room) {
  const bank = TEXTS[room.length];
  let text;
  do {
    text = bank[Math.floor(Math.random() * bank.length)];
  } while (bank.length > 1 && text === room.text);
  room.text = text;
  room.round += 1;
  room.state = "countdown";
  room.rematch.clear();
  room.players.forEach((p) => (p.progress = 0));
  for (const p of room.players) {
    const other = room.players.find((x) => x !== p);
    send(p, {
      type: "countdown",
      text,
      opponent: other.name,
      seconds: 3,
      length: room.length,
      round: room.round,
      score: { you: p.wins, opp: other.wins },
    });
  }
  setTimeout(() => {
    if (rooms.get(room.code) !== room || room.state !== "countdown") return;
    room.state = "racing";
    room.startAt = Date.now();
    room.players.forEach((p) => send(p, { type: "go" }));
  }, 3000);
}

function finishRace(room, winner) {
  room.state = "done";
  winner.wins += 1;
  const seconds = (Date.now() - room.startAt) / 1000;
  const minutes = Math.max(seconds, 0.5) / 60;
  const stats = (p) => ({
    wpm: Math.round(p.progress / 5 / minutes),
    percent: Math.round((p.progress / room.text.length) * 100),
  });
  for (const p of room.players) {
    const other = room.players.find((x) => x !== p);
    send(p, {
      type: "result",
      won: p === winner,
      seconds: Math.round(seconds * 10) / 10,
      round: room.round,
      score: { you: p.wins, opp: other ? other.wins : 0 },
      you: stats(p),
      opp: other ? stats(other) : null,
    });
  }
}

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.name = "Player";
  ws.room = null;
  ws.progress = 0;
  ws.wins = 0;

  ws.on("pong", () => (ws.isAlive = true));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "ping": {
        send(ws, { type: "pong", t: msg.t, online: wss.clients.size });
        break;
      }
      case "quick": {
        leaveCurrent(ws);
        ws.name = cleanName(msg.name);
        const length = cleanLength(msg.length);
        const waiting = queues[length];
        if (waiting && waiting !== ws && waiting.readyState === 1) {
          queues[length] = null;
          const room = newRoom(length);
          addPlayer(room, waiting);
          addPlayer(room, ws);
          startRound(room);
        } else {
          queues[length] = ws;
          send(ws, { type: "waiting", invite: false, length });
        }
        break;
      }
      case "create": {
        leaveCurrent(ws);
        ws.name = cleanName(msg.name);
        const room = newRoom(cleanLength(msg.length));
        addPlayer(room, ws);
        send(ws, { type: "waiting", invite: true, code: room.code, length: room.length });
        break;
      }
      case "join": {
        leaveCurrent(ws);
        ws.name = cleanName(msg.name);
        const code = String(msg.code || "").toUpperCase().trim().slice(0, 8);
        const room = rooms.get(code);
        if (!room || room.state !== "waiting" || room.players.length !== 1) {
          send(ws, { type: "error", message: "That invite link has expired or the duel already started. Ask your friend for a new one." });
          break;
        }
        addPlayer(room, ws);
        startRound(room);
        break;
      }
      case "progress": {
        const room = ws.room;
        if (!room || room.state !== "racing") break;
        const pos = Math.floor(Number(msg.pos));
        if (!Number.isFinite(pos) || pos < ws.progress || pos > room.text.length) break;
        const elapsed = (Date.now() - room.startAt) / 1000;
        if (pos > Math.floor((elapsed + 1) * MAX_CHARS_PER_SECOND)) break; // faster than humanly possible
        ws.progress = pos;
        const other = room.players.find((p) => p !== ws);
        send(other, { type: "opponent", pos });
        if (pos >= room.text.length) finishRace(room, ws);
        break;
      }
      case "rematch": {
        const room = ws.room;
        if (!room || room.state !== "done" || room.players.length !== 2) break;
        room.rematch.add(ws);
        if (room.rematch.size === 2) {
          startRound(room);
        } else {
          const other = room.players.find((p) => p !== ws);
          send(other, { type: "rematch_requested" });
        }
        break;
      }
      case "leave": {
        leaveCurrent(ws);
        break;
      }
    }
  });

  ws.on("close", () => leaveCurrent(ws));
  ws.on("error", () => {});
});

// Keep connections alive on hosts that close idle sockets, and drop dead ones.
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 25000);

server.listen(PORT, () => console.log(`Typing duel running on port ${PORT}`));
