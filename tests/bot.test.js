'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../shared/physics');
const Rules = require('../shared/rules');
const C = require('../shared/constants');
const Bot = require('../server/bot');
const { startServer, registered, once, emit } = require('./helpers');

const exact = { aimSd: 0, powerSd: 0 };
function table(balls, extra) {
  const s = Rules.newGame('pvp', 7);
  s.balls = s.balls.map(b => ({ ...b, potted: true }));
  for (const [id, x, y] of balls) Object.assign(s.balls.find(b => b.id === id), { x, y, potted: false });
  return Object.assign(s, { isBreak: false, kitchen: false, ballInHand: false }, extra);
}
function play(s, shot) {
  return Rules.applyShot(s, P.simulate(s.balls.map(b => ({ ...b })), P.prepareShot(shot, C.CUES[0])), { calledPocket: shot.calledPocket });
}

test('bot pots a makeable ball with its own group and keeps the turn', () => {
  const s = table([[0, 500, 250], [1, 750, 125], [9, 300, 420], [8, 150, 300]], { groups: ['solids', 'stripes'] });
  const shot = Bot.plan(s, 0, C.CUES[0], exact, () => 0.5);
  const ns = play(s, shot);
  assert.deepEqual(ns.lastShot.fouls, []);
  assert.ok(ns.lastShot.potted.includes(1), 'solid potted');
  assert.equal(ns.turn, 0);
});

test('bot calls a pocket on the 8-ball and wins with it', () => {
  const s = table([[0, 500, 250], [8, 750, 125], [9, 300, 420]], { groups: ['solids', 'stripes'] });
  assert.ok(Rules.needsCall(s, 0));
  const shot = Bot.plan(s, 0, C.CUES[0], exact, () => 0.5);
  assert.ok(Number.isInteger(shot.calledPocket));
  const ns = play(s, shot);
  assert.equal(ns.over, true);
  assert.equal(ns.winner, 0);
});

test('a full bot-vs-bot frame finishes with only legal cue-ball placements', () => {
  let s = Rules.newGame('pvp', 4242), n = 0;
  const sk = Bot.skillFor(3, () => 0.5);
  while (!s.over && n < 150) {
    const shot = Bot.plan(s, s.turn, C.CUES[0], sk);
    if (s.ballInHand) assert.ok(P.isValidCuePlacement(s.balls, shot.cueX, shot.cueY, s.kitchen), 'valid placement');
    s = play(s, shot); n++;
  }
  assert.equal(s.over, true, 'frame finished');
});

test('bot names look like real people and avoid names already in use', () => {
  for (const n of Bot.NAMES) assert.match(n, /^[A-Z][\w'-]+( [A-Z][\w'-]+)+$/);
  const taken = new Set(Bot.NAMES.slice(1).map(n => n.toLowerCase()));
  assert.equal(Bot.pickName(taken), Bot.NAMES[0]);
});

test('realtime: a computer player fills the seat when nobody else is searching', async () => {
  const srv = await startServer();
  const admin = await registered(srv.base, 'boss');
  const pl = await registered(srv.base, 'solo');
  await admin.patch(`/api/admin/users/${pl.user.id}`, { approved: true });
  const sock = await pl.socket();
  try {
    const st = await admin.get('/api/admin/settings');
    assert.equal(st.data.settings.botsEnabled, true, 'enabled by default');
    await admin.put('/api/admin/settings', { botsEnabled: false, botWaitSeconds: 1 });
    let early = false;
    const onStart = () => { early = true; };
    sock.on('match:start', onStart);
    assert.equal((await emit(sock, 'queue:join', { mode: 'pvp', tableId: 'phnom_penh' })).queued, true);
    await new Promise(r => setTimeout(r, 3800));
    sock.off('match:start', onStart);
    assert.equal(early, false);
    await emit(sock, 'queue:leave');
    assert.equal((await pl.get('/api/me')).data.user.coins, 1000, 'no match while bots are disabled');

    await admin.put('/api/admin/settings', { botsEnabled: true, botWaitSeconds: 1 });
    const started = once(sock, 'match:start', 6000);
    assert.equal((await emit(sock, 'queue:join', { mode: 'pvp', tableId: 'phnom_penh' })).queued, true);
    const { match } = await started;
    const botIdx = match.players.findIndex(p => p.id !== pl.user.id);
    const botP = match.players[botIdx];
    assert.ok(Bot.NAMES.includes(botP.name), 'real-sounding name');
    assert.equal(botP.bot, undefined, 'players are not told it is a computer');
    assert.equal(match.pot, 100);
    assert.equal((await pl.get('/api/me')).data.user.coins, 950, 'only the human pays the entry fee');
    const live = await admin.get('/api/admin/matches');
    assert.equal(live.data.matches[0].players.find(p => p.id === botP.id).bot, true, 'admin can see it is a computer');

    // play until the bot has aimed and taken a shot
    const aims = [];
    sock.on('match:aim', a => aims.push(a));
    let state = match.state, botShot = null;
    for (let i = 0; i < 6 && !botShot; i++) {
      const next = once(sock, 'match:shot', 15000);
      if (state.turn !== botIdx) {
        const r = await emit(sock, 'match:shot', state.ballInHand ? { angle: 0, power: 0.35, cueX: 200, cueY: 250, calledPocket: 0 } : { angle: 0, power: 0.35, calledPocket: 0 });
        assert.equal(r.ok, true, JSON.stringify(r));
      }
      const ev = await next;
      state = ev.state;
      if (ev.shooter === botIdx) botShot = ev;
      else await new Promise(r => setTimeout(r, ev.durationMs + 400));
    }
    assert.ok(botShot, 'the bot took its turn');
    assert.ok(aims.length >= 5, 'the bot aim is relayed like a human cue');

    const over = once(sock, 'match:over', 8000);
    await emit(sock, 'match:resign');
    const o = await over;
    assert.equal(o.winnerId, botP.id);
    const users = await admin.get('/api/admin/users');
    assert.equal(users.data.users.length, 2, 'bots are not stored as accounts');
    const h = await pl.get('/api/game/history');
    assert.ok([h.data.matches[0].p1, h.data.matches[0].p2].includes(botP.name), 'history shows the bot name');
    assert.equal(h.data.matches[0].won, false);
  } finally {
    sock.close();
    await srv.close();
  }
});
