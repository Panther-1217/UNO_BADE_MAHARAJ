// Last Card: multiplayer server. The server owns the game state; clients only send intents.
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const LC = require('./public/engine.js');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;
const AUTO_SKIP_MS = +process.env.AUTO_SKIP_MS || 25_000;      // skip an offline player's turn after this long
const ROOM_TTL_MS = 30 * 60_000;  // delete rooms nobody has been in for this long
const CHAT_KEEP = 100;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.send('ok'));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 16 * 1024 });

/** code -> { code, host, players:[{pub, token, name, sid, at, lastChat}], S, chat:[], emptySince, skipTimer } */
const rooms = new Map();
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rid = () => crypto.randomBytes(12).toString('base64url');
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n);

function genCode() {
  let c;
  do c = Array.from({ length: 5 }, () => ALPH[crypto.randomInt(ALPH.length)]).join('');
  while (rooms.has(c));
  return c;
}

function view(room, pub) {
  const v = LC.viewFor(room.S, pub);
  v.code = room.code;
  v.host = room.host;
  v.players = room.players.map((p) => ({ id: p.pub, name: p.name, online: !!p.sid }));
  return v;
}

function broadcast(room) {
  for (const p of room.players) if (p.sid) io.to(p.sid).emit('state', view(room, p.pub));
}

function onlineIds(room) { return new Set(room.players.filter((p) => p.sid).map((p) => p.pub)); }

// Hand host to someone online if the host is gone; mark empty rooms for cleanup.
function fixHost(room) {
  const online = room.players.filter((p) => p.sid);
  if (!online.length) { room.emptySince = room.emptySince || Date.now(); return; }
  room.emptySince = null;
  if (!online.some((p) => p.pub === room.host)) {
    room.host = online[0].pub;
    room.S.host = room.host;
  }
}

// If it's an offline player's turn, skip them after a grace period.
function scheduleAutoSkip(room) {
  clearTimeout(room.skipTimer);
  const S = room.S;
  if (S.status !== 'playing') return;
  const cur = S.order[S.turn];
  if (onlineIds(room).has(cur)) return;
  const key = `${S.round}:${S.turn}:${S.log[0]}`;
  room.skipTimer = setTimeout(() => {
    if (room.S.status !== 'playing' || `${room.S.round}:${room.S.turn}:${room.S.log[0]}` !== key) return;
    if (onlineIds(room).has(room.S.order[room.S.turn])) return;
    LC.skipTurn(room.S, `${room.S.names[cur] || 'Someone'} is offline and was skipped`);
    broadcast(room);
    scheduleAutoSkip(room);
  }, AUTO_SKIP_MS);
}

function changed(room) { fixHost(room); broadcast(room); scheduleAutoSkip(room); }

io.on('connection', (sock) => {
  let room = null;
  let me = null;
  const reply = (ack, body) => { if (typeof ack === 'function') ack(body); };

  function attach(r, p) {
    const old = p.sid && p.sid !== sock.id ? p.sid : null;
    room = r; me = p; p.sid = sock.id;
    sock.join(r.code);
    if (old) {
      const s = io.sockets.sockets.get(old);
      if (s) { s.emit('kicked', 'You opened this room somewhere else'); s.disconnect(true); }
    }
    sock.emit('chat:all', r.chat);
    changed(r);
  }

  function leaveRoom(explicit) {
    if (!room || !me) return;
    const r = room, p = me;
    room = null; me = null;
    sock.leave(r.code);
    if (p.sid === sock.id) p.sid = null;
    const inRound = r.S.status !== 'lobby' && r.S.order && r.S.order.includes(p.pub);
    // Leaving the lobby (or as a spectator) removes you; leaving mid-round keeps your seat so you can rejoin.
    if (explicit && !inRound) r.players = r.players.filter((x) => x !== p);
    changed(r);
  }

  sock.on('create', (data, ack) => {
    const name = clean(data?.name, 16);
    if (!name) return reply(ack, { error: 'Enter your name' });
    leaveRoom(true);
    const code = genCode();
    const p = { pub: rid(), token: clean(data?.token, 64) || rid(), name, sid: null, at: Date.now() };
    const r = { code, host: p.pub, players: [p], S: { status: 'lobby', host: p.pub, scores: {}, names: {}, round: 0 }, chat: [], emptySince: null, skipTimer: null };
    rooms.set(code, r);
    attach(r, p);
    reply(ack, { ok: true, code });
  });

  sock.on('join', (data, ack) => {
    const code = clean(data?.code, 5).toUpperCase();
    const name = clean(data?.name, 16);
    const token = clean(data?.token, 64);
    const r = rooms.get(code);
    if (!r) return reply(ack, { error: `No room found with code ${code || '?'}` });
    if (!name) return reply(ack, { error: 'Enter your name' });
    let p = token && r.players.find((x) => x.token === token);
    if (!p) {
      if (r.players.length >= MAX_PLAYERS) return reply(ack, { error: 'This room is full (10 players)' });
      p = { pub: rid(), token: token || rid(), name, sid: null, at: Date.now() };
      r.players.push(p);
    } else {
      p.name = name;
    }
    if (room && room !== r) leaveRoom(true);
    attach(r, p);
    reply(ack, { ok: true, code });
  });

  sock.on('move', (a, ack) => {
    if (!room || !me) return reply(ack, { error: 'You are not in a room' });
    if (!a || typeof a !== 'object') return reply(ack, { error: 'Bad move' });
    const act = { t: String(a.t || '') };
    if (act.t === 'play') { act.i = Number.isInteger(a.i) ? a.i : -1; act.c = String(a.c || ''); act.color = String(a.color || ''); act.uno = !!a.uno; }
    if (act.t === 'start') act.players = room.players.filter((p) => p.sid).slice(0, MAX_PLAYERS).map((p) => ({ id: p.pub, name: p.name }));
    try {
      room.S = LC.apply(structuredClone(room.S), me.pub, act);
    } catch (e) {
      return reply(ack, { error: e.message });
    }
    reply(ack, { ok: true });
    changed(room);
  });

  sock.on('chat', (text, ack) => {
    if (!room || !me) return reply(ack, { error: 'You are not in a room' });
    const t = clean(text, 200);
    if (!t) return reply(ack, { error: 'Empty message' });
    const now = Date.now();
    if (now - (me.lastChat || 0) < 500) return reply(ack, { error: 'Slow down a little' });
    me.lastChat = now;
    const m = { id: rid(), by: me.pub, name: me.name, text: t, at: now };
    room.chat.push(m);
    if (room.chat.length > CHAT_KEEP) room.chat.shift();
    io.to(room.code).emit('chat:new', m);
    reply(ack, { ok: true });
  });

  sock.on('leave', (_d, ack) => { leaveRoom(true); reply(ack, { ok: true }); });

  sock.on('disconnect', () => {
    if (room && me && me.sid === sock.id) { me.sid = null; changed(room); }
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    if (r.emptySince && now - r.emptySince > ROOM_TTL_MS) { clearTimeout(r.skipTimer); rooms.delete(code); }
  }
}, 60_000).unref();

server.listen(PORT, () => console.log(`Last Card running on http://localhost:${server.address().port}`));
module.exports = { server, rooms };
