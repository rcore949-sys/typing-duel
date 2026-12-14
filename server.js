const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "players.json");
let pool = null; // Postgres pool when DATABASE_URL is set

// ---------- Passages ----------
const TEXTS = {
  short: [
    "The night market glowed orange as vendors shouted prices over the hum of generators and music.",
    "A quiet keyboard, a steady breath and a clear head will beat raw speed every single time.",
    "Thunder rolled across the bay while the fishermen mended their nets and waited for the storm to pass.",
    "She pressed the final key, leaned back and watched the progress bar crawl toward the finish line.",
    "Fresh bread, loud radios and a long line of taxis announced the start of another busy morning.",
    "Good habits are small, boring and repeated daily, which is exactly why they change everything.",
    "The clock struck noon, the rivals shook hands, and a hundred tiny keys began to clatter.",
    "Warm rain drummed on the tin roof as the children raced to finish their homework before dinner.",
  ],
  medium: [
    "Every city has a rhythm if you stand still long enough to hear it. Buses sigh at the corner, shutters rattle open, and somewhere above the traffic a radio plays an old song that everybody quietly knows.",
    "A tournament is won in the quiet weeks before it starts. Nobody cheers for the hours of practice, yet those hours decide who stays calm when the countdown reaches zero.",
    "The ferry left the dock slowly, carrying schoolchildren, sacks of yams and a man selling cold drinks from a cooler. By the time the far shore appeared, he had sold out and was fast asleep.",
    "Typing is a conversation between your eyes and your fingers. Read a little ahead, trust your hands to follow, and let the words arrive without staring at each key as if it might bite.",
    "On Sunday afternoons the whole neighborhood smelled of smoked fish and fresh pepper sauce. Neighbors argued happily about football, children chased a flat ball down the lane, and nobody was in any hurry.",
    "When the lights finally came back on, the whole street cheered as if their team had scored. Fans whirred, phones began to charge, and someone started a story that was clearly longer than the night.",
    "A fast typist is rarely a frantic one. They breathe evenly, keep their shoulders loose, and treat every mistake as a small detour rather than a disaster that must be punished with panic.",
    "The old clock tower had not told the right time in years, yet people still met beneath it. Meeting there was a habit, a promise, and a good excuse to arrive a little late.",
  ],
  long: [
    "Long before the sun came up, the baker was already awake, shaping loaves by the light of a single lamp. By the time the first customers arrived, the whole lane smelled of warm bread, and the baker quietly decided that the best part of the job was knowing strangers would start their day with something made by his own hands.",
    "Racing someone online is a strange kind of closeness. You never see their face, only a small marker creeping across a line, yet you feel every burst and every stumble as if they were sitting right beside you. When the finish flashes up, win or lose, you are somehow glad to have shared the minute.",
    "The bus climbed the winding road for hours, past red cliffs, sleepy villages and fields of bright yellow flowers. Inside, a grandmother hummed, a student studied flash cards, and a toddler fell asleep against a bag of mangoes. Nobody spoke much, but the whole bus seemed to be traveling toward the same warm kitchen.",
    "Mastery rarely arrives with a bang. It builds quietly, one tidy repetition after another, until a task that once felt clumsy becomes smooth and almost automatic. You will not notice the exact day it happens. You will only notice, one afternoon, that you stopped thinking about your hands and started thinking about the words.",
    "At the edge of the harbor stood a lighthouse that nobody had needed for decades, but the town refused to let it fall apart. Every spring, volunteers scraped off the old paint, repaired the stairs and polished the great lens until it shone, because some things are worth keeping simply to remember who you are.",
    "A good teammate celebrates your wins louder than their own and tells you the truth when you are wrong. They share the map, split the work fairly and never keep score in private. Find a few people like that, hold on to them tightly, and most hard problems will start to look a lot smaller.",
    "Rain arrived without warning, and within minutes the market square turned into a shining mirror. Traders dragged tarps over their tomatoes, children splashed through puddles with bare feet, and a musician under a bright umbrella kept playing as though the storm had come just to keep him company.",
    "When the exam finally ended, the students poured into the courtyard blinking in the sunlight. Some compared answers, some groaned, and some just lay on the grass staring at the clouds. Nobody could change a single mark now, and strangely, that thought made the whole afternoon feel wonderfully light.",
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

function addLoaded(raw) {
  if (!raw || !raw.id || !raw.token || !raw.name) return;
  const wins = num(raw.wins);
  const losses = num(raw.losses);
  const p = {
    id: String(raw.id),
    token: String(raw.token),
    name: String(raw.name),
    wins,
    losses,
    streak: num(raw.streak),
    bestStreak: num(raw.bestStreak),
    bestWpm: num(raw.bestWpm),
    // Records saved before points existed get a starting score from their W/L.
    points: raw.points === undefined || raw.points === null ? Math.max(0, wins * 20 - losses * 10) : num(raw.points),
    createdAt: num(raw.createdAt),
  };
  players.set(p.id, p);
  byToken.set(p.token, p);
  byName.set(p.name.toLowerCase(), p.id);
}

function loadFromFile() {
  try {
    const arr = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    for (const raw of arr) addLoaded(raw);
    console.log(`Loaded ${players.size} players from ${DATA_FILE}`);
  } catch (e) {
    if (e.code !== "ENOENT") console.error("Could not read saved players:", e.message);
  }
}

// One-time import for a brand-new database: a committed snapshot of old records
// (name + stats only, no real token) that the original player can reclaim just by
// registering with that same name again. Until claimed, the token is a "SEEDED:"
// placeholder that no real browser will ever send, so it can never match by accident.
const SEED_FILE = path.join(__dirname, "seed-players.json");
function loadSeedFile() {
  try {
    const arr = JSON.parse(fs.readFileSync(SEED_FILE, "utf8"));
    for (const raw of arr) {
      addLoaded({
        id: "seed_" + crypto.randomBytes(6).toString("hex"),
        token: "SEEDED:" + crypto.randomBytes(16).toString("hex"),
        name: raw.name,
        wins: raw.wins,
        losses: raw.losses,
        streak: raw.streak,
        bestStreak: raw.bestStreak,
        bestWpm: raw.bestWpm,
        createdAt: Date.now(),
      });
    }
    console.log(`Imported ${arr.length} players from ${SEED_FILE} (unclaimed until someone registers with their name)`);
  } catch (e) {
    if (e.code !== "ENOENT") console.error("Could not read seed file:", e.message);
  }
}

// Saving: Postgres when DATABASE_URL is set (survives deploys), otherwise a JSON file.
const UPSERT = `INSERT INTO players (id, token, name, wins, losses, streak, best_streak, best_wpm, points, created_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
  ON CONFLICT (id) DO UPDATE SET wins=$4, losses=$5, streak=$6, best_streak=$7, best_wpm=$8, points=$9`;

async function initStore() {
  if (!process.env.DATABASE_URL) {
    console.log("No DATABASE_URL set: saving records to " + DATA_FILE + " (lost when the host wipes its disk)");
    loadFromFile();
    if (!players.size) loadSeedFile();
    return;
  }
  const { Pool } = require("pg");
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === "off" ? false : { rejectUnauthorized: false },
    max: 4,
  });
  pool.on("error", (e) => console.error("Database connection error:", e.message));
  let exists = true;
  try {
    await pool.query("SELECT 1 FROM players LIMIT 1");
  } catch (e) {
    if (e.code === "42P01" || /does not exist|not found|unknown table/i.test(e.message)) exists = false;
    else throw e;
  }
  if (!exists) {
    await pool.query(`CREATE TABLE players (
      id TEXT PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      wins INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0,
      streak INTEGER NOT NULL DEFAULT 0,
      best_streak INTEGER NOT NULL DEFAULT 0,
      best_wpm INTEGER NOT NULL DEFAULT 0,
      points INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0
    )`);
    console.log("Created the players table");
  }
  try {
    await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS players_name_key ON players (lower(name))");
  } catch (e) {
    console.error("Could not create the unique-name index (names are still checked in memory):", e.message);
  }
  const { rows } = await pool.query("SELECT * FROM players");
  for (const r of rows) {
    addLoaded({
      id: r.id, token: r.token, name: r.name, wins: r.wins, losses: r.losses, streak: r.streak,
      bestStreak: r.best_streak, bestWpm: r.best_wpm, points: r.points, createdAt: Number(r.created_at),
    });
  }
  console.log(`Loaded ${players.size} players from the database`);
  if (!players.size) {
    // First run on a fresh database: import an old JSON file if there is one,
    // otherwise fall back to the committed seed snapshot.
    loadFromFile();
    if (!players.size) loadSeedFile();
    for (const p of players.values()) markDirty(p);
  }
}

const dirty = new Set();
let flushTimer = null;
let flushChain = Promise.resolve();

function markDirty(p) {
  dirty.add(p.id);
  scheduleFlush();
}
function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; flushNow(); }, 1500);
}
function flushNow() {
  flushChain = flushChain.then(doFlush).catch((e) => console.error("Save failed:", e.message));
  return flushChain;
}
async function doFlush() {
  if (!dirty.size) return;
  const ids = [...dirty];
  dirty.clear();
  if (pool) {
    for (const id of ids) {
      const p = players.get(id);
      if (!p) continue;
      try {
        await pool.query(UPSERT, [p.id, p.token, p.name, p.wins, p.losses, p.streak, p.bestStreak, p.bestWpm, p.points, p.createdAt]);
      } catch (e) {
        console.error("Could not save " + p.name + ":", e.message);
        dirty.add(id); // try again on the next flush
        scheduleFlush();
      }
    }
  } else {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DATA_FILE + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify([...players.values()]));
      fs.renameSync(tmp, DATA_FILE);
    } catch (e) {
      console.error("Could not save players:", e.message);
    }
  }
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
    points: p.points,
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
    points: 0,
    createdAt: Date.now(),
  };
  players.set(p.id, p);
  byToken.set(p.token, p);
  byName.set(name.toLowerCase(), p.id);
  markDirty(p);
  return p;
}

function bumpBest(p, wpm) {
  if (wpm > 0 && wpm <= MAX_RANKED_WPM && wpm > p.bestWpm) {
    p.bestWpm = wpm;
    return true;
  }
  return false;
}

// ---------- Points ----------
// Win:  +20, plus a speed bonus (WPM / 4), plus a streak bonus (+4 for each win in a row after the first, up to +20).
// Loss: -10 (never below 0 points). Forfeit wins get the base and streak bonus but no speed bonus.
// Racing the same opponent more than 5 times in an hour stops earning or costing points (anti win-trading).
const PAIR_LIMIT = 5;
const pairLog = new Map(); // "idA|idB" -> { n, t }

function pairCountsForPoints(a, b) {
  const key = a.id < b.id ? a.id + "|" + b.id : b.id + "|" + a.id;
  const now = Date.now();
  let e = pairLog.get(key);
  if (!e || now - e.t > 3600000) {
    e = { n: 0, t: now };
    pairLog.set(key, e);
  }
  e.n += 1;
  return e.n <= PAIR_LIMIT;
}

// Updates both players' lifetime records after a race.
function recordRace(winnerWs, loserWs, wStats, lStats, forfeit) {
  const w = winnerWs.player;
  const l = loserWs.player;
  const out = { winnerBest: false, loserBest: false, winnerDelta: 0, loserDelta: 0 };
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
  if (pairCountsForPoints(w, l)) {
    const speed = !forfeit && wStats && wStats.wpm > 0 && wStats.wpm <= MAX_RANKED_WPM ? Math.round(wStats.wpm / 4) : 0;
    const streakBonus = Math.min(w.streak - 1, 5) * 4;
    const gain = 20 + speed + streakBonus;
    const loss = Math.min(10, l.points);
    w.points += gain;
    l.points -= loss;
    out.winnerDelta = gain;
    out.loserDelta = -loss;
  }
  markDirty(w);
  markDirty(l);
  return out;
}

// ---------- Leaderboard ----------
const SORTS = {
  points: (a, b) => b.points - a.points || b.wins - a.wins || a.losses - b.losses || b.bestWpm - a.bestWpm,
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
  if (!SORTS[by]) by = "points";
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

const MAX_PARTY = 8;

function newRoom(length, mode) {
  const room = {
    code: makeCode(), mode: mode || "duel", players: [], spectators: new Set(), host: null,
    state: "waiting", length, round: 0, rematch: new Set(), text: "", startAt: 0, finishedCount: 0, endTimer: null,
  };
  rooms.set(room.code, room);
  return room;
}

function toSpectators(room, obj) {
  for (const s of room.spectators) send(s, obj);
}

function watchSnapshot(room) {
  return {
    type: "watch_start",
    code: room.code,
    mode: room.mode,
    length: room.length,
    text: room.text,
    round: room.round,
    state: room.state,
    elapsed: room.state === "racing" ? (Date.now() - room.startAt) / 1000 : 0,
    racers: room.players.map((p) => ({ id: p.player.id, name: p.name, pos: p.progress })),
  };
}

function partyState(room, ws) {
  return {
    type: "party",
    code: room.code,
    length: room.length,
    state: room.state,
    max: MAX_PARTY,
    host: room.host ? { id: room.host.player.id, name: room.host.name } : null,
    players: room.players.map((p) => ({ id: p.player.id, name: p.name })),
    youAreHost: room.host === ws,
  };
}

function broadcastParty(room) {
  for (const p of room.players) send(p, partyState(room, p));
}

function stopWatching(ws) {
  if (ws.watching) {
    ws.watching.spectators.delete(ws);
    ws.watching = null;
  }
}

function closeRoom(room, message) {
  clearTimeout(room.endTimer);
  for (const s of room.spectators) {
    s.watching = null;
    send(s, { type: "watch_end", message });
  }
  room.spectators.clear();
  rooms.delete(room.code);
  pushLobbyAll();
}

function addPlayer(room, ws) {
  room.players.push(ws);
  ws.room = room;
  ws.wins = 0;
  ws.progress = 0;
  ws.finished = false;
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
  const live = [];
  for (const r of rooms.values()) {
    if (r.state !== "countdown" && r.state !== "racing") continue;
    live.push({ code: r.code, mode: r.mode, length: r.length, state: r.state, names: r.players.map((p) => p.name), watching: r.spectators.size });
  }
  return { type: "lobby", challenges: list, mine, requested, live, online: wss.clients.size };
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
  stopWatching(ws);
  const room = ws.room;
  if (!room) return;
  room.players = room.players.filter((p) => p !== ws);
  ws.room = null;

  if (room.mode === "party") {
    if (!room.players.length) return closeRoom(room, "The group room closed.");
    if (room.host === ws) room.host = room.players[0];
    if (room.state === "countdown" || room.state === "racing") {
      if (room.players.length < 2) {
        clearTimeout(room.endTimer);
        room.state = "waiting";
        for (const p of room.players) send(p, { type: "party_abort", message: "Everyone else left, so the race was cancelled." });
        toSpectators(room, { type: "watch_end", message: "The race was cancelled because players left." });
      } else if (room.state === "racing" && room.players.every((p) => p.finished)) {
        endParty(room);
      }
    }
    broadcastParty(room);
    pushLobbyAll();
    return;
  }

  const others = room.players;
  // Walking out of a live race counts as a forfeit.
  const forfeit = room.state === "racing" && others.length === 1 && ws.player && others[0].player;
  const rec = forfeit ? recordRace(others[0], ws, null, null, true) : null;
  for (const other of others) {
    other.room = null;
    send(other, { type: "opponent_left", forfeit: !!forfeit });
    if (forfeit) send(other, { type: "profile", profile: publicProfile(other.player), delta: rec.winnerDelta });
    sendLobby(other);
  }
  closeRoom(room, "A player left the match.");
}

function startRound(room) {
  const bank = TEXTS[room.length];
  let text;
  do {
    text = bank[Math.floor(Math.random() * bank.length)];
  } while (bank.length > 1 && text === room.text);
  room.text = text;
  room.round += 1;
  const round = room.round;
  room.state = "countdown";
  room.rematch.clear();
  room.finishedCount = 0;
  clearTimeout(room.endTimer);
  room.players.forEach((p) => {
    p.progress = 0;
    p.finished = false;
    p.finishInfo = null;
  });
  if (room.mode === "party") {
    const racers = room.players.map((x) => ({ id: x.player.id, name: x.name }));
    for (const p of room.players) {
      send(p, { type: "countdown", party: true, text, racers, seconds: 3, length: room.length, round });
    }
  } else {
    for (const p of room.players) {
      const other = room.players.find((x) => x !== p);
      send(p, {
        type: "countdown",
        text,
        opponent: other.name,
        seconds: 3,
        length: room.length,
        round,
        score: { you: p.wins, opp: other.wins },
      });
    }
  }
  toSpectators(room, watchSnapshot(room));
  pushLobbyAll();
  setTimeout(() => {
    if (rooms.get(room.code) !== room || room.state !== "countdown" || room.round !== round) return;
    room.state = "racing";
    room.startAt = Date.now();
    room.players.forEach((p) => send(p, { type: "go" }));
    toSpectators(room, { type: "watch_go" });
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
  const rec = loser ? recordRace(winner, loser, wStats, lStats, false) : { winnerBest: false, loserBest: false, winnerDelta: 0, loserDelta: 0 };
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
      delta: p === winner ? rec.winnerDelta : rec.loserDelta,
      profile: p.player ? publicProfile(p.player) : null,
    });
  }
  toSpectators(room, {
    type: "watch_result",
    mode: "duel",
    winner: winner.name,
    seconds: Math.round(seconds * 10) / 10,
    racers: room.players.map((p) => ({ id: p.player.id, name: p.name, ...stats(p) })),
  });
  pushLobbyAll();
}

// ----- Group races (unranked): the host waits for everyone, then presses start -----
function partyFinish(room, ws) {
  ws.finished = true;
  room.finishedCount += 1;
  const secs = (Date.now() - room.startAt) / 1000;
  ws.finishInfo = {
    place: room.finishedCount,
    seconds: Math.round(secs * 10) / 10,
    wpm: Math.round(room.text.length / 5 / (Math.max(secs, 0.5) / 60)),
  };
  send(ws, { type: "finished", ...ws.finishInfo });
  if (room.finishedCount === 1) room.endTimer = setTimeout(() => endParty(room), 15000); // stragglers get 15s
  if (room.players.every((p) => p.finished)) endParty(room);
}

function endParty(room) {
  if (room.state !== "racing") return;
  clearTimeout(room.endTimer);
  room.state = "waiting"; // back to the room, ready for the host to start another
  const secs = (Date.now() - room.startAt) / 1000;
  const minutes = Math.max(secs, 0.5) / 60;
  const len = room.text.length;
  const rows = room.players.map((p) => ({
    id: p.player.id,
    name: p.name,
    finished: !!p.finished,
    place: p.finished ? p.finishInfo.place : 0,
    wpm: p.finished ? p.finishInfo.wpm : Math.round(p.progress / 5 / minutes),
    percent: p.finished ? 100 : Math.round((p.progress / len) * 100),
  }));
  rows.sort((a, b) => (a.finished && b.finished ? a.place - b.place : a.finished ? -1 : b.finished ? 1 : b.percent - a.percent));
  rows.forEach((r, i) => (r.place = i + 1));
  for (const p of room.players) send(p, { type: "party_result", ranking: rows });
  toSpectators(room, { type: "watch_result", mode: "party", ranking: rows });
  broadcastParty(room);
  pushLobbyAll();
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
        const existingId = byName.get(v.name.toLowerCase());
        if (existingId) {
          const existing = players.get(existingId);
          if (existing && existing.token.startsWith("SEEDED:")) {
            // Unclaimed migrated record: whoever registers with this exact name
            // first inherits its stats, same as reconnecting with an old account.
            byToken.delete(existing.token);
            existing.token = crypto.randomBytes(16).toString("hex");
            byToken.set(existing.token, existing);
            markDirty(existing);
            authenticate(ws, existing);
            send(ws, { type: "registered", token: existing.token, profile: publicProfile(existing) });
            sendLobby(ws);
            break;
          }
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
        send(ws, leaderboardFor(String(msg.by || "points"), ws.player));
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
      case "create_party": {
        leaveCurrent(ws);
        const room = newRoom(cleanLength(msg.length), "party");
        room.host = ws;
        addPlayer(room, ws);
        broadcastParty(room);
        break;
      }
      case "join": {
        leaveCurrent(ws);
        const code = String(msg.code || "").toUpperCase().trim().slice(0, 8);
        const room = rooms.get(code);
        const gone = "That invite link has expired or the race already started. Ask your friend for a new one.";
        if (!room || room.state !== "waiting" || room.players.some((p) => p.player === ws.player)) {
          send(ws, { type: "error", message: gone });
          break;
        }
        if (room.mode === "party") {
          if (room.players.length >= MAX_PARTY) {
            send(ws, { type: "error", message: "That group room is full (" + MAX_PARTY + " players)." });
            break;
          }
          addPlayer(room, ws);
          broadcastParty(room);
          break;
        }
        if (room.players.length !== 1) {
          send(ws, { type: "error", message: gone });
          break;
        }
        addPlayer(room, ws);
        startRound(room);
        break;
      }
      case "party_start": {
        const room = ws.room;
        if (!room || room.mode !== "party" || room.host !== ws || room.state !== "waiting" || room.players.length < 2) break;
        startRound(room);
        break;
      }
      case "party_length": {
        const room = ws.room;
        if (!room || room.mode !== "party" || room.host !== ws || room.state !== "waiting") break;
        room.length = cleanLength(msg.length);
        broadcastParty(room);
        break;
      }

      // ----- Spectators -----
      case "watch": {
        if (ws.room) break;
        stopWatching(ws);
        clearLobbyState(ws);
        const room = rooms.get(String(msg.code || "").toUpperCase().trim().slice(0, 8));
        if (!room || (room.state !== "countdown" && room.state !== "racing")) {
          send(ws, { type: "watch_end", message: "That match has already finished." });
          sendLobby(ws);
          break;
        }
        room.spectators.add(ws);
        ws.watching = room;
        send(ws, watchSnapshot(room));
        pushLobbyAll();
        break;
      }
      case "unwatch": {
        stopWatching(ws);
        sendLobby(ws);
        pushLobbyAll();
        break;
      }

      // ----- Racing -----
      case "progress": {
        const room = ws.room;
        if (!room || room.state !== "racing" || ws.finished) break;
        const pos = Math.floor(Number(msg.pos));
        if (!Number.isFinite(pos) || pos < ws.progress || pos > room.text.length) break;
        const elapsed = (Date.now() - room.startAt) / 1000;
        if (pos > Math.floor((elapsed + 1) * MAX_CHARS_PER_SECOND)) break; // faster than humanly possible
        ws.progress = pos;
        toSpectators(room, { type: "watch_pos", id: ws.player.id, pos });
        if (room.mode === "party") {
          for (const p of room.players) if (p !== ws) send(p, { type: "racer", id: ws.player.id, pos });
          if (pos >= room.text.length) partyFinish(room, ws);
        } else {
          const other = room.players.find((p) => p !== ws);
          send(other, { type: "opponent", pos });
          if (pos >= room.text.length) finishRace(room, ws);
        }
        break;
      }
      case "rematch": {
        const room = ws.room;
        if (!room || room.mode !== "duel" || room.state !== "done" || room.players.length !== 2) break;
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
  const cutoff = Date.now() - 3600000;
  for (const [k, e] of pairLog) if (e.t < cutoff) pairLog.delete(k);
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 25000);

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    await flushNow();
    if (pool) { try { await pool.end(); } catch {} }
    process.exit(0);
  });
}

initStore()
  .then(() => server.listen(PORT, () => console.log(`Typing duel running on port ${PORT}`)))
  .catch((e) => {
    // Refuse to run without the database: running anyway would quietly lose everyone's records.
    console.error("Could not start (database problem):", e.message);
    process.exit(1);
  });
