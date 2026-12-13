const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "players.json");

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

// ---------- Player records (saved to a JSON file) ----------
const players = new Map(); // id -> player
const byToken = new Map(); // secret token -> player
const byName = new Map(); // lowercase name -> id
const MAX_PLAYERS = 20000;
const MAX_RANKED_WPM = 300; // anything faster is not counted on the leaderboard

const num = (v) => Math.max(0, Math.floor(Number(v)) || 0);

function loadPlayers() {
  try {
    const arr = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    for (const raw of arr) {
      if (!raw || !raw.id || !raw.token || !raw.name) continue;
      const p = {
        id: String(raw.id),
        token: String(raw.token),
        name: String(raw.name),
        wins: num(raw.wins),
        losses: num(raw.losses),
        streak: num(raw.streak),
        bestStreak: num(raw.bestStreak),
        bestWpm: num(raw.bestWpm),
        createdAt: num(raw.createdAt),
      };
      players.set(p.id, p);
      byToken.set(p.token, p);
      byName.set(p.name.toLowerCase(), p.id);
    }
    console.log(`Loaded ${players.size} players`);
  } catch (e) {
    if (e.code !== "ENOENT") console.error("Could not read saved players:", e.message);
  }
}

function saveNow() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DATA_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify([...players.values()]));
    fs.renameSync(tmp, DATA_FILE);
  } catch (e) {
    console.error("Could not save players:", e.message);
  }
}
let saveTimer = null;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, 1500);
}

function publicProfile(p) {
  const games = p.wins + p.losses;
  return {
    id: p.id,
    name: p.name,
    wins: p.wins,
    losses: p.losses,
    games,
    winRate: games ? Math.round((p.wins / games) * 100) : 0,
    streak: p.streak,
    bestStreak: p.bestStreak,
    bestWpm: p.bestWpm,
    unbeaten: p.losses === 0 && p.wins > 0,
  };
}

function validateName(raw) {
  const name = String(raw || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  if (name.length < 2) return { error: "Your name needs at least 2 characters." };
  if (name.length > 16) return { error: "Keep your name to 16 characters or fewer." };
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(name)) {
    return { error: "Use letters, numbers, spaces, dots, dashes or underscores." };
  }
  return { name };
}

function createPlayer(name) {
  const p = {
    id: crypto.randomBytes(6).toString("hex"),
    token: crypto.randomBytes(16).toString("hex"),
    name,
    wins: 0,
    losses: 0,
    streak: 0,
    bestStreak: 0,
    bestWpm: 0,
    createdAt: Date.now(),
  };
  players.set(p.id, p);
  byToken.set(p.token, p);
  byName.set(name.toLowerCase(), p.id);
  saveSoon();
  return p;
}

function bumpBest(p, wpm) {
  if (wpm > 0 && wpm <= MAX_RANKED_WPM && wpm > p.bestWpm) {
    p.bestWpm = wpm;
    return true;
  }
  return false;
}

// Updates both players' lifetime records after a race.
function recordRace(winnerWs, loserWs, wStats, lStats, forfeit) {
  const w = winnerWs.player;
  const l = loserWs.player;
  const out = { winnerBest: false, loserBest: false };
  if (!w || !l) return out;
  w.wins += 1;
  w.streak += 1;
  if (w.streak > w.bestStreak) w.bestStreak = w.streak;
  l.losses += 1;
  l.streak = 0;
  if (!forfeit) {
    out.winnerBest = bumpBest(w, wStats.wpm);
    // A loser who nearly finished still gets their speed counted.
    if (lStats && lStats.percent >= 90) out.loserBest = bumpBest(l, lStats.wpm);
  }
  saveSoon();
  return out;
}

// ---------- Leaderboard ----------
const SORTS = {
  wpm: (a, b) => b.bestWpm - a.bestWpm || b.wins - a.wins || a.losses - b.losses,
  wins: (a, b) => b.wins - a.wins || a.losses - b.losses || b.bestWpm - a.bestWpm,
  streak: (a, b) => b.bestStreak - a.bestStreak || b.wins - a.wins || a.losses - b.losses,
};
const boardCache = {};

function sortedBoard(by) {
  const hit = boardCache[by];
  if (hit && Date.now() - hit.t < 3000) return hit.list;
  const list = [...players.values()]
    .filter((p) => (by === "wpm" ? p.bestWpm > 0 : p.wins + p.losses > 0))
    .sort((a, b) => SORTS[by](a, b) || a.name.localeCompare(b.name));
  boardCache[by] = { t: Date.now(), list };
  return list;
}

function leaderboardFor(by, me) {
  if (!SORTS[by]) by = "wpm";
  const list = sortedBoard(by);
  const rows = list.slice(0, 50).map((p, i) => ({ rank: i + 1, me: !!me && p.id === me.id, ...publicProfile(p) }));
  if (me && !rows.some((r) => r.me)) {
    const idx = list.findIndex((p) => p.id === me.id);
    if (idx >= 0) rows.push({ rank: idx + 1, me: true, outside: true, ...publicProfile(me) });
  }
  return { type: "leaderboard", by, total: list.length, rows };
}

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

// ---------- WebSocket: lobby, challenges and racing ----------
const wss = new WebSocketServer({ server, maxPayload: 2048 });
const rooms = new Map(); // code -> room
const sockets = new Map(); // player id -> live socket
const challenges = new Map(); // host player id -> { hostId, length, requests:Set<playerId> }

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

// ----- Open challenges (the lobby board) -----
function lobbyFor(ws) {
  const me = ws.player.id;
  const list = [];
  let mine = null;
  let requested = null;
  for (const c of challenges.values()) {
    const host = players.get(c.hostId);
    if (!host) continue;
    if (c.hostId === me) {
      mine = {
        length: c.length,
        requests: [...c.requests].map((id) => players.get(id)).filter(Boolean).map(publicProfile),
      };
      continue;
    }
    if (c.requests.has(me)) requested = c.hostId;
    list.push({ id: c.hostId, length: c.length, player: publicProfile(host), requests: c.requests.size });
  }
  return { type: "lobby", challenges: list, mine, requested, online: wss.clients.size };
}

function sendLobby(ws) {
  if (ws.player && !ws.room) send(ws, lobbyFor(ws));
}

function pushLobbyAll() {
  for (const ws of wss.clients) sendLobby(ws);
}

// Removes this player's open challenge and any challenge they have clicked.
function clearLobbyState(ws, silent) {
  const p = ws.player;
  if (!p) return;
  let changed = challenges.delete(p.id);
  for (const c of challenges.values()) if (c.requests.delete(p.id)) changed = true;
  if (changed && !silent) pushLobbyAll();
}

function authenticate(ws, p) {
  const old = sockets.get(p.id);
  if (old && old !== ws) {
    // Same player opened in a second tab: the newest tab wins.
    leaveCurrent(old);
    old.player = null;
    send(old, { type: "replaced" });
    try { old.close(); } catch {}
  }
  ws.player = p;
  ws.name = p.name;
  sockets.set(p.id, ws);
}

function leaveCurrent(ws) {
  clearLobbyState(ws);
  const room = ws.room;
  if (!room) return;
  const others = room.players.filter((p) => p !== ws);
  room.players = others;
  ws.room = null;
  // Walking out of a live race counts as a forfeit.
  const forfeit = room.state === "racing" && others.length === 1 && ws.player && others[0].player;
  if (forfeit) recordRace(others[0], ws, null, null, true);
  for (const other of others) {
    other.room = null;
    send(other, { type: "opponent_left", forfeit: !!forfeit });
    if (forfeit) send(other, { type: "profile", profile: publicProfile(other.player) });
    sendLobby(other);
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
  const loser = room.players.find((x) => x !== winner);
  const seconds = (Date.now() - room.startAt) / 1000;
  const minutes = Math.max(seconds, 0.5) / 60;
  const stats = (p) => ({
    wpm: Math.round(p.progress / 5 / minutes),
    percent: Math.round((p.progress / room.text.length) * 100),
  });
  const wStats = stats(winner);
  const lStats = loser ? stats(loser) : null;
  const rec = loser ? recordRace(winner, loser, wStats, lStats, false) : { winnerBest: false, loserBest: false };
  for (const p of room.players) {
    const other = room.players.find((x) => x !== p);
    send(p, {
      type: "result",
      won: p === winner,
      seconds: Math.round(seconds * 10) / 10,
      round: room.round,
      score: { you: p.wins, opp: other ? other.wins : 0 },
      you: p === winner ? wStats : lStats,
      opp: p === winner ? lStats : wStats,
      newBest: p === winner ? rec.winnerBest : rec.loserBest,
      profile: p.player ? publicProfile(p.player) : null,
    });
  }
}

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.name = "Player";
  ws.player = null;
  ws.room = null;
  ws.progress = 0;
  ws.wins = 0;
  ws.regTries = 0;

  ws.on("pong", () => (ws.isAlive = true));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    // Only a few things are allowed before the player is signed in.
    if (!ws.player && !["ping", "hello", "register", "leaderboard"].includes(msg.type)) return;

    switch (msg.type) {
      case "ping": {
        send(ws, { type: "pong", t: msg.t, online: wss.clients.size });
        break;
      }

      // ----- Accounts -----
      case "hello": {
        if (ws.player) break;
        const p = byToken.get(String(msg.token || ""));
        if (!p) {
          send(ws, { type: "need_register" });
          break;
        }
        authenticate(ws, p);
        send(ws, { type: "welcome", profile: publicProfile(p) });
        sendLobby(ws);
        break;
      }
      case "register": {
        if (ws.player) break;
        if (++ws.regTries > 30) {
          send(ws, { type: "register_error", message: "Too many attempts. Reload the page and try again." });
          break;
        }
        const v = validateName(msg.name);
        if (v.error) {
          send(ws, { type: "register_error", message: v.error });
          break;
        }
        if (byName.has(v.name.toLowerCase())) {
          send(ws, { type: "register_error", message: "That name is already taken. Try another one." });
          break;
        }
        if (players.size >= MAX_PLAYERS) {
          send(ws, { type: "register_error", message: "Registration is full right now." });
          break;
        }
        const p = createPlayer(v.name);
        authenticate(ws, p);
        send(ws, { type: "registered", token: p.token, profile: publicProfile(p) });
        sendLobby(ws);
        break;
      }
      case "leaderboard": {
        send(ws, leaderboardFor(String(msg.by || "wpm"), ws.player));
        break;
      }
      case "lobby": {
        sendLobby(ws);
        break;
      }

      // ----- Challenge board -----
      case "post": {
        if (ws.room) break;
        const length = cleanLength(msg.length);
        const mine = challenges.get(ws.player.id);
        if (mine && mine.length === length) break;
        clearLobbyState(ws, true); // drops any challenge they had clicked, and their old post
        challenges.set(ws.player.id, { hostId: ws.player.id, length, requests: new Set() });
        pushLobbyAll();
        break;
      }
      case "withdraw": {
        if (challenges.delete(ws.player.id)) pushLobbyAll();
        break;
      }
      case "request": {
        if (ws.room) break;
        const c = challenges.get(String(msg.id || ""));
        if (!c || c.hostId === ws.player.id) {
          sendLobby(ws);
          break;
        }
        clearLobbyState(ws, true);
        c.requests.add(ws.player.id);
        pushLobbyAll();
        break;
      }
      case "unrequest": {
        let changed = false;
        for (const c of challenges.values()) if (c.requests.delete(ws.player.id)) changed = true;
        if (changed) pushLobbyAll();
        break;
      }
      case "decline": {
        const c = challenges.get(ws.player.id);
        const id = String(msg.id || "");
        if (c && c.requests.delete(id)) {
          send(sockets.get(id), { type: "notice", message: ws.player.name + " passed on your challenge." });
          pushLobbyAll();
        }
        break;
      }
      case "accept": {
        if (ws.room) break;
        const c = challenges.get(ws.player.id);
        const id = String(msg.id || "");
        const other = sockets.get(id);
        if (!c || !c.requests.has(id) || !other || other.room || other.readyState !== 1) {
          sendLobby(ws);
          break;
        }
        const length = c.length;
        clearLobbyState(ws, true);
        clearLobbyState(other, true);
        const room = newRoom(length);
        addPlayer(room, ws);
        addPlayer(room, other);
        startRound(room);
        pushLobbyAll();
        break;
      }

      // ----- Invite links -----
      case "create": {
        leaveCurrent(ws);
        const room = newRoom(cleanLength(msg.length));
        addPlayer(room, ws);
        send(ws, { type: "waiting", invite: true, code: room.code, length: room.length });
        break;
      }
      case "join": {
        leaveCurrent(ws);
        const code = String(msg.code || "").toUpperCase().trim().slice(0, 8);
        const room = rooms.get(code);
        if (!room || room.state !== "waiting" || room.players.length !== 1 || room.players[0].player === ws.player) {
          send(ws, { type: "error", message: "That invite link has expired or the duel already started. Ask your friend for a new one." });
          break;
        }
        addPlayer(room, ws);
        startRound(room);
        break;
      }

      // ----- Racing -----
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
        sendLobby(ws);
        break;
      }
    }
  });

  ws.on("close", () => {
    leaveCurrent(ws);
    if (ws.player && sockets.get(ws.player.id) === ws) sockets.delete(ws.player.id);
  });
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

loadPlayers();
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { saveNow(); process.exit(0); });
}
server.listen(PORT, () => console.log(`Typing duel running on port ${PORT}`));
