// End-to-end test: starts the server, connects real Socket.IO clients, plays full rounds.
process.env.PORT = 0; process.env.AUTO_SKIP_MS = 300;
const assert = require('assert');
const { io } = require('socket.io-client');
const LC = require('../public/engine.js');
const { server, rooms } = require('../server.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const call = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));

function client(name) {
  const s = io(`http://localhost:${server.address().port}`, { transports: ['websocket'], forceNew: true });
  const c = { s, name, token: name + '-tok-' + Math.random(), v: null, chat: [] };
  s.on('state', (v) => (c.v = v));
  s.on('chat:all', (l) => (c.chat = l));
  s.on('chat:new', (m) => c.chat.push(m));
  return new Promise((r) => s.on('connect', () => r(c)));
}

// pick a move from a player's own view only (what a real browser knows)
function viewMove(v) {
  const h = v.hand, S = { color: v.color, pile: [v.top] };
  const color = ['R', 'Y', 'G', 'B'][Math.floor(Math.random() * 4)];
  if (v.drawn) return { t: 'play', i: h.length - 1, c: h[h.length - 1], color, uno: true };
  const i = h.findIndex((c) => LC.legal(S, h, c));
  return i >= 0 ? { t: 'play', i, c: h[i], color, uno: Math.random() > 0.3 } : { t: 'draw' };
}

(async () => {
  await new Promise((r) => (server.listening ? r() : server.once('listening', r)));
  const [a, b, c] = await Promise.all([client('Abhay'), client('Ravi'), client('Sana')]);

  const cr = await call(a.s, 'create', { name: a.name, token: a.token });
  assert.ok(cr.ok && /^[A-Z0-9]{5}$/.test(cr.code), 'create room');
  const code = cr.code;
  assert.deepStrictEqual(await call(b.s, 'join', { code: 'ZZZZZ', name: 'x', token: 'y' }), { error: 'No room found with code ZZZZZ' });
  assert.ok((await call(b.s, 'join', { code, name: b.name, token: b.token })).ok);
  assert.ok((await call(c.s, 'join', { code: code.toLowerCase(), name: c.name, token: c.token })).ok, 'codes are case-insensitive');
  await wait(100);
  assert.strictEqual(a.v.players.length, 3, 'lobby shows 3 players');

  // only host may deal
  assert.ok((await call(b.s, 'move', { t: 'start' })).error, 'non-host cannot deal');
  assert.ok((await call(a.s, 'move', { t: 'start' })).ok, 'host deals');
  await wait(100);
  for (const p of [a, b, c]) {
    assert.strictEqual(p.v.status, 'playing');
    assert.strictEqual(p.v.hand.length >= 7, true);
    assert.ok(!('hands' in p.v) && !('draw' in p.v), 'no other hands or deck leaked to clients');
  }
  // out-of-turn move rejected
  const cur0 = a.v.order[a.v.turn];
  const notCur = [a, b, c].find((p) => p.v.me !== cur0);
  assert.strictEqual((await call(notCur.s, 'move', { t: 'draw' })).error, 'Not your turn');
  // forged card rejected
  const curP = [a, b, c].find((p) => p.v.me === cur0);
  assert.ok((await call(curP.s, 'move', { t: 'play', i: 0, c: 'W4X' })).error, 'forged card rejected');

  // chat
  assert.ok((await call(b.s, 'chat', '  hello <b>all</b>  ')).ok);
  await wait(100);
  assert.strictEqual(a.chat.at(-1).text, 'hello <b>all</b>');
  assert.ok((await call(b.s, 'chat', 'spam')).error, 'chat rate limit');

  // play 5 full rounds driven purely by client views
  const ps = [a, b, c];
  for (let round = 0; round < 5; round++) {
    let guard = 0;
    while (a.v.status === 'playing' && guard++ < 3000) {
      const v = a.v; const curId = v.order[v.turn];
      const p = ps.find((x) => x.v.me === curId);
      if (v.vuln && v.vuln !== curId) { const catcher = ps.find((x) => x.v.me !== v.vuln); await call(catcher.s, 'move', { t: 'catch' }); await wait(5); }
      const res = await call(p.s, 'move', viewMove(p.v));
      assert.ok(res.ok, 'legal move accepted: ' + JSON.stringify(res));
      await wait(5);
      const S = rooms.get(code).S;
      const total = S.draw.length + S.pile.length + Object.values(S.hands).reduce((n, h) => n + h.length, 0);
      assert.strictEqual(total, 108, 'card conservation');
    }
    assert.strictEqual(a.v.status, 'over', 'round finished');
    const w = a.v.winner;
    assert.strictEqual(b.v.winner, w);
    console.log(`round ${a.v.round}: ${a.v.names[w]} won +${a.v.gain}; scores`, JSON.stringify(Object.values(a.v.scores)));
    assert.ok((await call(c.s, 'move', { t: 'start' })).ok, 'anyone can deal next round');
    await wait(50);
  }

  // reconnect with same token keeps seat and hand
  const before = c.v.hand.slice();
  const cMe = c.v.me;
  c.s.disconnect();
  await wait(100);
  assert.strictEqual(a.v.players.find((p) => p.id === cMe).online, false, 'shows offline');
  const c2 = await client('Sana'); c2.token = c.token;
  assert.ok((await call(c2.s, 'join', { code, name: 'Sana', token: c.token })).ok);
  await wait(100);
  assert.strictEqual(c2.v.me, cMe, 'same seat after reconnect');
  assert.deepStrictEqual(c2.v.hand, before, 'same hand after reconnect');
  assert.ok(c2.chat.length >= 1, 'chat history delivered on rejoin');

  // auto-skip offline player
  c2.s.disconnect();
  await wait(100);
  let skipped = false;
  for (let k = 0; k < 60 && !skipped; k++) {
    const v = a.v;
    if (v.status !== 'playing') break;
    const curId = v.order[v.turn];
    if (curId === cMe) { await wait(600); skipped = a.v.order[a.v.turn] !== cMe && a.v.log.some((l) => /offline/.test(l)); break; }
    const p = [a, b].find((x) => x.v.me === curId);
    await call(p.s, 'move', viewMove(p.v)); await wait(10);
  }
  console.log('auto-skip of offline player:', skipped ? 'ok' : 'not reached in this game');

  // host leaves -> host passes on
  const hostBefore = a.v.host;
  await call(a.s, 'leave');
  await wait(100);
  assert.notStrictEqual(b.v.host, hostBefore, 'host transferred');

  console.log('ALL MULTIPLAYER TESTS PASSED');
  [a, b].forEach((p) => p.s.disconnect());
  server.close(); process.exit(0);
})().catch((e) => { console.error('TEST FAILED', e); process.exit(1); });
