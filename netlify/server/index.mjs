import { upgradeWebSocket } from "@netlify/server";

// Rooms live in this long-lived server process. That is the point of Netlify Server:
// one process holds every open WebSocket and the game state, so players see each other live.
const rooms = new Map();
const ROOM_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_PLAYERS = 12;
const startedAt = Date.now();

const rid = () => Math.random().toString(36).slice(2, 10);
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);

function newCode() {
  const letters = "ABCDEFGHJKMNPQRSTUVWXYZ";
  for (let i = 0; i < 50; i++) {
    let c = "";
    for (let j = 0; j < 4; j++) c += letters[Math.floor(Math.random() * letters.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}


// ---- Bots: scripted players so the game is playable solo. They are labelled as bots in the UI. ----
const BOT_NAMES = ["Elfie", "Jingle", "Frosty", "Cocoa", "Tinsel", "Nutmeg", "Holly"];
const BOT_WISHES = [
  "A snow day that lasts until March", "Socks that heat themselves", "Unlimited gingerbread, zero dishes",
  "A reindeer that does my commute", "One quiet hour on Christmas morning", "A fireplace that makes its own cocoa",
  "My cat finally learning to wrap gifts", "Fairy lights that never tangle", "A year of free pancakes",
  "Santa's spare sleigh for one weekend", "Leftovers that taste better on day three", "A snowman that tells jokes",
  "Grandma's cookie recipe, but the real one", "Every flight on time, just this once", "A neighbour who returns the ladder",
  "A pet penguin, but only for December", "Matching pyjamas for the whole street", "Wrapping paper that cuts itself",
  "A cozy cabin with fast wifi", "Nobody asking when I'm getting married", "A snowball that never melts",
  "Eggnog that is actually good", "Ten extra minutes in bed, daily", "A carol I can finally sing in tune",
];

function addBot(room) {
  if (room.players.size >= MAX_PLAYERS) return null;
  const used = new Set([...room.players.values()].map((x) => x.name));
  const usedW = new Set([...room.players.values()].map((x) => x.wish));
  const name = BOT_NAMES.find((n) => !used.has(n));
  const pool = BOT_WISHES.filter((w) => !usedW.has(w));
  if (!name || !pool.length) return null;
  const bot = { id: rid(), name, score: 0, wish: pool[Math.floor(Math.random() * pool.length)], online: true, ws: null, bot: true };
  room.players.set(bot.id, bot);
  return bot;
}

// Each bot "thinks" for a few seconds, then guesses. Roughly one guess in three is right.
function scheduleBotGuesses(room) {
  const w = room.order[room.idx];
  const idx = room.idx;
  for (const b of room.players.values()) {
    if (!b.bot || b.id === w.authorId) continue;
    setTimeout(() => {
      if (room.phase !== "guessing" || room.idx !== idx || room.guesses.has(b.id)) return;
      const others = [...room.players.values()].filter((x) => x.id !== b.id);
      let target;
      if (Math.random() < 0.3) target = w.authorId;
      else {
        const wrong = others.filter((x) => x.id !== w.authorId);
        target = (wrong.length ? wrong : others)[Math.floor(Math.random() * (wrong.length || others.length))].id;
      }
      handle(room, b, { type: "guess", target });
    }, 1500 + Math.random() * 3500);
  }
}

function send(p, msg) {
  try {
    if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
  } catch {}
}

function view(room, p) {
  const players = [...room.players.values()].map((x) => ({
    id: x.id, name: x.name, score: x.score, online: x.online, wished: !!x.wish, bot: !!x.bot,
  }));
  const v = {
    type: "state", code: room.code, you: p.id, host: room.hostId, phase: room.phase,
    players, round: room.idx + 1, total: room.order.length, myWish: p.wish || null,
  };
  if (room.phase === "guessing" || room.phase === "reveal") {
    const w = room.order[room.idx];
    v.wish = w.text;
    v.isAuthor = w.authorId === p.id;
    v.guessed = room.guesses.has(p.id);
    v.guessCount = room.guesses.size;
    v.needed = room.players.size - 1;
  }
  if (room.phase === "reveal") {
    const w = room.order[room.idx];
    v.author = w.authorId;
    v.results = [...room.guesses.entries()].map(([gid, tid]) => ({ id: gid, picked: tid, right: tid === w.authorId }));
    v.gained = room.gained;
  }
  return v;
}

function push(room) {
  for (const p of room.players.values()) send(p, view(room, p));
}

function beginGuess(room) {
  room.guesses = new Map();
  room.gained = {};
  room.phase = "guessing";
  scheduleBotGuesses(room);
}

function reveal(room) {
  const w = room.order[room.idx];
  const author = room.players.get(w.authorId);
  let fooled = 0;
  room.gained = {};
  for (const [gid, tid] of room.guesses) {
    const g = room.players.get(gid);
    if (!g) continue;
    if (tid === w.authorId) { g.score += 1; room.gained[gid] = (room.gained[gid] || 0) + 1; }
    else fooled++;
  }
  if (author && fooled) { author.score += fooled; room.gained[author.id] = (room.gained[author.id] || 0) + fooled; }
  room.phase = "reveal";
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function handle(room, p, m) {
  room.touched = Date.now();
  const isHost = room.hostId === p.id;
  switch (m.type) {
    case "wish":
      if (room.phase !== "lobby") return;
      p.wish = clean(m.text, 140) || null;
      break;
    case "addbot":
      if (!isHost || room.phase !== "lobby") return;
      addBot(room);
      break;
    case "start": {
      if (!isHost || room.phase !== "lobby") return;
      const wished = [...room.players.values()].filter((x) => x.wish);
      if (wished.length < 3) return send(p, { type: "error", message: "Need at least 3 wishes to start." });
      room.order = shuffle(wished.map((x) => ({ authorId: x.id, text: x.wish })));
      room.idx = 0;
      beginGuess(room);
      break;
    }
    case "guess": {
      if (room.phase !== "guessing") return;
      const w = room.order[room.idx];
      if (w.authorId === p.id || room.guesses.has(p.id)) return;
      const t = String(m.target || "");
      if (!room.players.has(t) || t === p.id) return;
      room.guesses.set(p.id, t);
      const needed = [...room.players.values()].filter((x) => x.id !== w.authorId && x.online).length;
      if (room.guesses.size >= needed) reveal(room);
      break;
    }
    case "reveal":
      if (!isHost || room.phase !== "guessing") return;
      reveal(room);
      break;
    case "next":
      if (!isHost || room.phase !== "reveal") return;
      if (room.idx + 1 >= room.order.length) room.phase = "done";
      else { room.idx++; beginGuess(room); }
      break;
    case "again":
      if (!isHost || room.phase !== "done") return;
      room.phase = "lobby";
      room.order = []; room.idx = 0;
      for (const x of room.players.values()) x.wish = null;
      break;
    default:
      return;
  }
  push(room);
}

function onJoin(ws, m, state) {
  const name = clean(m.name, 16);
  let room, p;
  if (m.create) {
    if (!name) return ws.send(JSON.stringify({ type: "error", message: "Pick a name first." }));
    const code = newCode();
    if (!code) return ws.send(JSON.stringify({ type: "error", message: "Server busy, try again." }));
    room = { code, players: new Map(), hostId: null, phase: "lobby", order: [], idx: 0, guesses: new Map(), gained: {}, touched: Date.now() };
    rooms.set(code, room);
    room.solo = !!m.solo;
  } else {
    room = rooms.get(clean(m.code, 4).toUpperCase());
    if (!room) return ws.send(JSON.stringify({ type: "error", message: "No room with that code.", fatal: true }));
  }
  p = m.pid && room.players.get(String(m.pid));
  if (!p) {
    if (!name) return ws.send(JSON.stringify({ type: "error", message: "Pick a name first." }));
    if (room.phase !== "lobby") return ws.send(JSON.stringify({ type: "error", message: "That game already started." }));
    if (room.players.size >= MAX_PLAYERS) return ws.send(JSON.stringify({ type: "error", message: "Room is full." }));
    p = { id: rid(), name, score: 0, wish: null, online: true, ws };
    room.players.set(p.id, p);
    if (!room.hostId) room.hostId = p.id;
    if (room.solo && room.players.size === 1) { addBot(room); addBot(room); addBot(room); }
  } else {
    p.ws = ws; p.online = true;
  }
  state.room = room; state.p = p;
  send(p, { type: "joined", pid: p.id, code: room.code });
  push(room);
}

export default async (req) => {
  const url = new URL(req.url);
  if (url.pathname === "/api/ws" && req.headers.get("upgrade") === "websocket") {
    const { socket, response } = upgradeWebSocket(req);
    const state = { room: null, p: null };
    socket.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === "join") return onJoin(socket, m, state);
      if (state.room && state.p) handle(state.room, state.p, m);
    };
    socket.onclose = () => {
      const { room, p } = state;
      if (!room || !p || p.ws !== socket) return;
      p.online = false;
      if (room.hostId === p.id) {
        const next = [...room.players.values()].find((x) => x.online && !x.bot);
        if (next) room.hostId = next.id;
      }
      push(room);
    };
    return response;
  }
  if (url.pathname === "/api/health") {
    return Response.json({ ok: true, rooms: rooms.size, upSeconds: Math.round((Date.now() - startedAt) / 1000) });
  }
  return new Response("Not found", { status: 404 });
};

setInterval(() => {
  const now = Date.now();
  for (const [c, r] of rooms) if (now - r.touched > ROOM_TTL_MS) rooms.delete(c);
}, 10 * 60 * 1000).unref?.();
