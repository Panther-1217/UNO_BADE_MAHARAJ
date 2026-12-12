/* Last Card game engine: shared by the server (authoritative) and the browser (practice mode + UI hints). */
(function (root) {
  const COLORS = ['R', 'Y', 'G', 'B'];
  const CNAME = { R: 'red', Y: 'yellow', G: 'green', B: 'blue' };

  const shuffle = (a) => {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  // 108 cards: per colour one 0, two each of 1-9, Skip (S), Reverse (V), Draw Two (D); 4 Wild (WW), 4 Wild Draw Four (W4)
  function newDeck() {
    const d = [];
    for (const c of COLORS) {
      d.push(c + '0');
      for (let k = 0; k < 2; k++) {
        for (let n = 1; n <= 9; n++) d.push(c + n);
        d.push(c + 'S', c + 'V', c + 'D');
      }
    }
    for (let i = 0; i < 4; i++) d.push('WW', 'W4');
    return shuffle(d);
  }

  const pts = (c) => (c[0] === 'W' ? 50 : /\d/.test(c[1]) ? +c[1] : 20);
  const nm = (S, id) => (S.names && S.names[id]) || 'Someone';
  const nx = (S, k) => {
    const n = S.order.length;
    return (((S.turn + S.dir * k) % n) + n) % n;
  };
  const label = (c) =>
    c === 'WW' ? 'a wild' : c === 'W4' ? 'a wild +4' : CNAME[c[0]] + ' ' + ({ S: 'skip', V: 'reverse', D: '+2' }[c[1]] || c[1]);

  function note(S, t) { S.log = [t, ...(S.log || [])].slice(0, 6); }

  function give(S, id, k) {
    for (let i = 0; i < k; i++) {
      if (!S.draw.length) {
        const top = S.pile.pop();
        S.draw = shuffle(S.pile);
        S.pile = [top];
      }
      if (!S.draw.length) break;
      S.hands[id].push(S.draw.pop());
    }
  }

  // S only needs {color, pile} here, so the client can call it with a view.
  function legal(S, hand, c) {
    if (c === 'W4') return !hand.some((x) => x[0] === S.color);
    if (c[0] === 'W') return true;
    const top = S.pile[S.pile.length - 1];
    return c[0] === S.color || (top[0] !== 'W' && c[1] === top[1]);
  }

  function skipTurn(S, why) {
    const cur = S.order[S.turn];
    S.drawn = null;
    if (S.vuln && S.vuln !== cur) S.vuln = null;
    note(S, why || `${nm(S, cur)} was skipped`);
    S.turn = nx(S, 1);
  }

  function deal(S, players) {
    const n = players.length;
    S.order = players.map((p) => p.id);
    S.names = {};
    players.forEach((p) => (S.names[p.id] = p.name));
    S.scores = S.scores || {};
    S.order.forEach((id) => { if (S.scores[id] == null) S.scores[id] = 0; });
    S.round = (S.round || 0) + 1;
    S.draw = newDeck();
    S.hands = {};
    S.order.forEach((id) => (S.hands[id] = []));
    for (let k = 0; k < 7; k++) for (const id of S.order) S.hands[id].push(S.draw.pop());
    let top;
    for (;;) {
      top = S.draw.pop();
      if (top[0] !== 'W') break;
      S.draw.splice(Math.floor(Math.random() * S.draw.length), 0, top);
    }
    S.pile = [top];
    S.color = top[0];
    S.dir = 1;
    S.drawn = null;
    S.vuln = null;
    S.winner = null;
    S.gain = 0;
    S.log = [];
    const s = (S.round - 1) % n;
    S.turn = s;
    note(S, `Round ${S.round}: ${nm(S, S.order[s])} starts on ${label(top)}`);
    if (top[1] === 'S') { note(S, `${nm(S, S.order[s])} is skipped`); S.turn = nx(S, 1); }
    else if (top[1] === 'V') { if (n === 2) S.turn = nx(S, 1); else S.dir = -1; }
    else if (top[1] === 'D') { give(S, S.order[s], 2); note(S, `${nm(S, S.order[s])} draws 2 and is skipped`); S.turn = nx(S, 1); }
    S.status = 'playing';
  }

  // Mutates S. Throws Error(message) for illegal moves. Callers should pass a copy if they need rollback.
  function apply(S, me, a) {
    const fail = (m) => { throw new Error(m); };
    if (a.t === 'start') {
      if (S.status === 'playing') fail('A round is already running');
      const ps = (a.players || []).slice(0, 10);
      if (S.status === 'lobby' && me !== S.host && ps.some((p) => p.id === S.host)) fail('Only the host can deal');
      if (ps.length < 2) fail('You need at least 2 players online');
      deal(S, ps);
      return S;
    }
    if (S.status !== 'playing') fail('No round in progress');
    const cur = S.order[S.turn];
    if (a.t === 'catch') {
      const v = S.vuln;
      if (!v || v === me) fail('Nothing to catch');
      if (!S.order.includes(me)) fail('Only players can catch');
      if (S.drawn && cur === v) { const h = S.hands[v], dc = h.pop(); give(S, v, 2); h.push(dc); }
      else give(S, v, 2);
      S.vuln = null;
      note(S, `${nm(S, me)} caught ${nm(S, v)}: +2 cards`);
      return S;
    }
    if (a.t === 'uno') {
      if (S.vuln !== me) fail('Nothing to call');
      S.vuln = null;
      note(S, `${nm(S, me)}: "Last card!"`);
      return S;
    }
    if (a.t === 'skip') {
      if (me !== S.host || cur === me) fail('Only the host can skip a player');
      skipTurn(S, `Host skipped ${nm(S, cur)}`);
      return S;
    }
    if (cur !== me) fail('Not your turn');
    if (S.vuln && S.vuln !== me) S.vuln = null;
    const hand = S.hands[me];
    if (a.t === 'draw') {
      if (S.drawn) fail('You already drew');
      const before = hand.length;
      give(S, me, 1);
      if (hand.length === before) { note(S, `${nm(S, me)} passed (no cards left)`); S.turn = nx(S, 1); return S; }
      if (legal(S, hand, hand[hand.length - 1])) { S.drawn = true; note(S, `${nm(S, me)} drew a card`); }
      else { note(S, `${nm(S, me)} drew and passed`); S.turn = nx(S, 1); }
      return S;
    }
    if (a.t === 'pass') {
      if (!S.drawn) fail('Draw first');
      S.drawn = null;
      note(S, `${nm(S, me)} kept it and passed`);
      S.turn = nx(S, 1);
      return S;
    }
    if (a.t === 'play') {
      const i = a.i, c = hand[i];
      if (c === undefined || c !== a.c) fail('That card is not in your hand');
      if (S.drawn && i !== hand.length - 1) fail('You can only play the card you just drew');
      if (!legal(S, hand, c)) fail(c === 'W4' ? 'Wild +4 only when you have no card of the current colour' : "That card doesn't match");
      if (c[0] === 'W' && !COLORS.includes(a.color)) fail('Pick a colour');
      const had2 = hand.length === 2;
      hand.splice(i, 1);
      S.pile.push(c);
      S.color = c[0] === 'W' ? a.color : c[0];
      S.drawn = null;
      note(S, `${nm(S, me)} played ${label(c)}${c[0] === 'W' ? ' → ' + CNAME[S.color] : ''}`);
      if (hand.length === 1) { if (had2 && a.uno) note(S, `${nm(S, me)}: "Last card!"`); else S.vuln = me; }
      const n = S.order.length, v = c[1];
      if (v === 'S') S.turn = nx(S, 2);
      else if (v === 'V') { if (n === 2) S.turn = nx(S, 2); else { S.dir *= -1; S.turn = nx(S, 1); } }
      else if (v === 'D' || c === 'W4') {
        const k = v === 'D' ? 2 : 4, vic = S.order[nx(S, 1)];
        give(S, vic, k);
        note(S, `${nm(S, vic)} draws ${k} and is skipped`);
        S.turn = nx(S, 2);
      } else S.turn = nx(S, 1);
      if (!hand.length) {
        let p = 0;
        for (const id of S.order) if (id !== me) for (const x of S.hands[id]) p += pts(x);
        S.scores[me] = (S.scores[me] || 0) + p;
        S.winner = me; S.gain = p; S.vuln = null; S.status = 'over';
        note(S, `${nm(S, me)} wins the round (+${p})`);
      }
      return S;
    }
    fail('Unknown move');
  }

  function botMove(S, id) {
    const h = S.hands[id];
    const color = () => {
      const n = { R: 0, Y: 0, G: 0, B: 0 };
      h.forEach((c) => { if (c[0] !== 'W') n[c[0]]++; });
      return COLORS.reduce((a, b) => (n[b] > n[a] ? b : a), COLORS[Math.floor(Math.random() * 4)]);
    };
    const uno = Math.random() > 0.2;
    if (S.drawn) { const i = h.length - 1; return { t: 'play', i, c: h[i], color: color(), uno }; }
    const o = h.map((c, i) => ({ c, i })).filter((x) => legal(S, h, x.c))
      .sort((a, b) => (a.c[0] === 'W') - (b.c[0] === 'W') || pts(b.c) - pts(a.c));
    return o.length ? { t: 'play', i: o[0].i, c: o[0].c, color: color(), uno } : { t: 'draw' };
  }

  // What one player is allowed to see: their own hand, everyone else's card counts.
  function viewFor(S, pid) {
    const v = { status: S.status, host: S.host, round: S.round || 0, me: pid, names: S.names || {}, scores: S.scores || {}, log: S.log || [] };
    if (S.status === 'lobby') return v;
    const counts = {};
    S.order.forEach((i) => (counts[i] = S.hands[i].length));
    return Object.assign(v, {
      order: S.order, counts, hand: S.hands[pid] || null, top: S.pile[S.pile.length - 1], color: S.color,
      turn: S.turn, dir: S.dir, drawn: S.drawn, vuln: S.vuln, winner: S.winner, gain: S.gain, drawLeft: S.draw.length,
    });
  }

  const api = { COLORS, CNAME, newDeck, pts, label, legal, deal, apply, skipTurn, botMove, viewFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LC = api;
})(typeof self !== 'undefined' ? self : this);
