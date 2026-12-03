'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Rules = require('../shared/rules');

// Build a fake simulation result from a state: pot the listed ids.
function result(state, { pocketed = [], firstHit = null, rail = true } = {}) {
  const balls = state.balls.map(b => ({ ...b, potted: b.potted || pocketed.includes(b.id) }));
  return { balls, events: { pocketed, firstHit, railAfterContact: rail, pockets: {} } };
}
function afterBreak(mode = 'pvp') {
  const s = Rules.newGame(mode, 3);
  return Rules.applyShot(s, result(s, { firstHit: 1 }));
}
function potAll(state, ids) { for (const b of state.balls) if (ids.includes(b.id)) b.potted = true; return state; }

test('break without pot passes turn, no foul', () => {
  const s = Rules.newGame('pvp', 1);
  assert.equal(s.isBreak, true);
  assert.equal(s.kitchen, true);
  const n = Rules.applyShot(s, result(s, { firstHit: 5, rail: false }));
  assert.equal(n.turn, 1);
  assert.deepEqual(n.lastShot.fouls, []);
  assert.equal(n.ballInHand, false);
  assert.equal(n.isBreak, false);
});

test('potting on the break keeps the turn and leaves the table open', () => {
  const s = Rules.newGame('pvp', 1);
  const n = Rules.applyShot(s, result(s, { firstHit: 1, pocketed: [3] }));
  assert.equal(n.turn, 0);
  assert.deepEqual(n.groups, [null, null]);
});

test('8-ball on the break is respotted', () => {
  const s = Rules.newGame('pvp', 1);
  const n = Rules.applyShot(s, result(s, { firstHit: 1, pocketed: [8] }));
  assert.equal(n.over, false);
  assert.equal(n.balls.find(b => b.id === 8).potted, false);
});

test('first legal pot after the break assigns groups', () => {
  const s = afterBreak(); // turn = 1
  const n = Rules.applyShot(s, result(s, { firstHit: 11, pocketed: [11] }));
  assert.deepEqual(n.groups, ['solids', 'stripes']);
  assert.equal(n.turn, 1, 'shooter keeps turn');
});

test('scratch is a foul: opponent gets ball in hand, cue ball respotted', () => {
  const s = afterBreak();
  const n = Rules.applyShot(s, result(s, { firstHit: 2, pocketed: [0] }));
  assert.equal(n.turn, 0);
  assert.equal(n.ballInHand, true);
  assert.ok(n.lastShot.fouls.includes('Cue ball potted'));
  assert.equal(n.balls.find(b => b.id === 0).potted, false);
});

test('hitting the wrong group first is a foul', () => {
  let s = afterBreak();
  s.groups = ['stripes', 'solids'];
  const n = Rules.applyShot(s, result(s, { firstHit: 10 }));
  assert.ok(n.lastShot.fouls.includes('Wrong ball hit first'));
  assert.equal(n.ballInHand, true);
});

test('no ball hit and no cushion after contact are fouls', () => {
  const s = afterBreak();
  assert.ok(Rules.applyShot(s, result(s, { firstHit: null })).lastShot.fouls.includes('No ball hit'));
  assert.ok(Rules.applyShot(s, result(s, { firstHit: 2, rail: false })).lastShot.fouls.includes('No cushion after contact'));
});

test('potting the 8-ball early loses the game', () => {
  let s = afterBreak();
  s.groups = ['stripes', 'solids'];
  const n = Rules.applyShot(s, result(s, { firstHit: 1, pocketed: [8] }));
  assert.equal(n.over, true);
  assert.equal(n.winner, 0);
});

test('potting the 8-ball after clearing your group wins', () => {
  let s = afterBreak();
  s.groups = ['stripes', 'solids'];
  potAll(s, [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(Rules.targetGroup(s), 'eight');
  const n = Rules.applyShot(s, result(s, { firstHit: 8, pocketed: [8] }));
  assert.equal(n.over, true);
  assert.equal(n.winner, 1);
});

test('potting the 8-ball with a scratch loses even when cleared', () => {
  let s = afterBreak();
  s.groups = ['stripes', 'solids'];
  potAll(s, [1, 2, 3, 4, 5, 6, 7]);
  const n = Rules.applyShot(s, result(s, { firstHit: 8, pocketed: [8, 0] }));
  assert.equal(n.winner, 0);
});

test('timeout passes the turn with ball in hand', () => {
  const s = afterBreak();
  const n = Rules.applyTimeout(s);
  assert.equal(n.turn, 0);
  assert.equal(n.ballInHand, true);
});

test('co-op: turns alternate every shot and clearing the table succeeds', () => {
  let s = Rules.newGame('coop', 2);
  s = Rules.applyShot(s, result(s, { firstHit: 1, pocketed: [1] }));
  assert.equal(s.turn, 1, 'alternates even after a pot');
  potAll(s, [2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15]);
  s = Rules.applyShot(s, result(s, { firstHit: 8, pocketed: [8] }));
  assert.equal(s.over, true);
  assert.equal(s.success, true);
});

test('co-op: 8-ball too early fails, fouls cost an extra shot, shot limit fails', () => {
  let s = Rules.newGame('coop', 2);
  s = Rules.applyShot(s, result(s, { firstHit: 1 }));
  const early = Rules.applyShot(s, result(s, { firstHit: 8, pocketed: [8] }));
  assert.equal(early.success, false);
  const foul = Rules.applyShot(s, result(s, { firstHit: 2, pocketed: [0] }));
  assert.equal(foul.shots, s.shots + 2);
  assert.equal(foul.ballInHand, true);
  let t = { ...s, shots: s.maxShots - 1 };
  t = Rules.applyShot(t, result(t, { firstHit: 2 }));
  assert.equal(t.over, true);
  assert.equal(t.reason, 'Out of shots');
});

test('practice mode keeps the same player and has no shot limit', () => {
  let s = Rules.newGame('practice', 4);
  for (let i = 0; i < 50; i++) s = Rules.applyShot(s, result(s, { firstHit: 1 }));
  assert.equal(s.turn, 0);
  assert.equal(s.over, false);
});

test('called pocket: 8-ball must drop in the nominated pocket', () => {
  let s = afterBreak();
  s.groups = ['stripes', 'solids'];
  potAll(s, [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(Rules.needsCall(s, 1), true);
  assert.equal(Rules.needsCall(s, 0), false, 'opponent still has stripes');
  const withPocket = (pocket) => { const r = result(s, { firstHit: 8, pocketed: [8] }); r.events.pockets = { 8: pocket }; return r; };
  const ok = Rules.applyShot(s, withPocket(2), { calledPocket: 2 });
  assert.equal(ok.winner, 1);
  const wrong = Rules.applyShot(s, withPocket(3), { calledPocket: 2 });
  assert.equal(wrong.winner, 0);
  assert.match(wrong.reason, /wrong pocket/);
  assert.equal(Rules.needsCall(Rules.newGame('pvp', 1), 0), false, 'never on the break');
  assert.equal(Rules.needsCall(Rules.newGame('coop', 1), 0), false, 'PvP only');
});
