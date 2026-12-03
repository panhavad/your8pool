/* 8-ball rules (PvP) and co-op clear rules, shared by server and client. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./physics'), require('./constants'));
  else root.PoolRules = factory(root.PoolPhysics, root.PoolConstants);
})(typeof self !== 'undefined' ? self : this, function (P, C) {
  'use strict';

  function groupOf(id) {
    if (id === 8) return 'eight';
    if (id >= 1 && id <= 7) return 'solids';
    if (id >= 9 && id <= 15) return 'stripes';
    return 'cue';
  }
  function remaining(balls, group) {
    return balls.filter(b => !b.potted && groupOf(b.id) === group).length;
  }
  function objectsLeft(balls) { return balls.filter(b => !b.potted && b.id !== 0 && b.id !== 8).length; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  /** mode: 'pvp' | 'coop' | 'practice' */
  function newGame(mode, seed, opts) {
    opts = opts || {};
    return {
      mode,
      balls: P.rack(seed),
      turn: 0,
      groups: [null, null],
      ballInHand: true,
      kitchen: true,
      isBreak: true,
      over: false,
      winner: null,
      success: null,
      shots: 0,
      maxShots: mode === 'coop' ? (opts.maxShots || C.COOP.maxShots) : null,
      players: mode === 'practice' ? 1 : 2,
      lastShot: null,
      reason: ''
    };
  }

  /** Which group the current shooter must hit first ('solids'|'stripes'|'eight'|null=open). */
  function targetGroup(state, who) {
    const p = who == null ? state.turn : who;
    if (state.mode !== 'pvp') return objectsLeft(state.balls) === 0 ? 'eight' : 'any';
    const g = state.groups[p];
    if (!g) return null;
    return remaining(state.balls, g) === 0 ? 'eight' : g;
  }

  function placeCueAfterScratch(s) {
    const cue = s.balls.find(b => b.id === 0);
    cue.potted = false;
    const spot = P.freeSpot(s.balls, P.HEAD.x, P.HEAD.y, 0);
    cue.x = spot.x; cue.y = spot.y;
  }
  function respotEight(s) {
    const eight = s.balls.find(b => b.id === 8);
    eight.potted = false;
    const spot = P.freeSpot(s.balls, P.FOOT.x, P.FOOT.y, 8);
    eight.x = spot.x; eight.y = spot.y;
  }

  /** Applies a simulated shot ({events, balls}) to a game state, returning a new state.
   *  meta.calledPocket (0-5): pocket nominated for the 8-ball; potting it elsewhere loses. */
  function applyShot(prev, result, meta) {
    const s = clone(prev);
    const ev = result.events;
    const calledPocket = meta && Number.isInteger(meta.calledPocket) ? meta.calledPocket : null;
    s.balls = clone(result.balls);
    const shooter = s.turn;
    const potted = ev.pocketed.filter(id => id !== 0);
    const scratch = ev.pocketed.indexOf(0) !== -1;
    const eightPotted = potted.indexOf(8) !== -1;
    const fouls = [];
    const notes = [];
    s.shots++;

    if (s.mode === 'pvp') {
      const opp = 1 - shooter;
      const myGroup = s.groups[shooter];
      const clearedBefore = !!myGroup && remaining(prev.balls, myGroup) === 0;
      if (scratch) fouls.push('Cue ball potted');
      if (ev.firstHit === null) fouls.push('No ball hit');
      else if (!s.isBreak) {
        if (myGroup) {
          const target = clearedBefore ? 'eight' : myGroup;
          if (groupOf(ev.firstHit) !== target) fouls.push('Wrong ball hit first');
        } else if (ev.firstHit === 8) fouls.push('Hit the 8-ball first');
        if (!fouls.length && potted.length === 0 && !ev.railAfterContact) fouls.push('No cushion after contact');
      }
      if (eightPotted) {
        if (s.isBreak) { respotEight(s); notes.push('8-ball respotted'); }
        else {
          s.over = true;
          const wrongPocket = calledPocket !== null && ev.pockets && ev.pockets[8] !== undefined && ev.pockets[8] !== calledPocket;
          if (myGroup && clearedBefore && fouls.length === 0 && !wrongPocket) { s.winner = shooter; s.reason = 'potted the 8-ball'; }
          else if (myGroup && clearedBefore && fouls.length === 0 && wrongPocket) { s.winner = opp; s.reason = '8-ball went into the wrong pocket'; }
          else { s.winner = opp; s.reason = fouls.length ? 'opponent fouled on the 8-ball' : 'opponent potted the 8-ball early'; }
        }
      }
      if (!s.over) {
        if (!myGroup && !s.isBreak && fouls.length === 0) {
          const first = potted.find(id => id !== 8);
          if (first) {
            s.groups[shooter] = groupOf(first);
            s.groups[opp] = groupOf(first) === 'solids' ? 'stripes' : 'solids';
            notes.push('Groups assigned');
          }
        }
        const g = s.groups[shooter];
        const own = potted.filter(id => id !== 8 && (!g || groupOf(id) === g)).length;
        const keep = fouls.length === 0 && own > 0;
        if (!keep) s.turn = opp;
        s.ballInHand = fouls.length > 0;
        if (scratch || (fouls.length > 0)) { if (scratch) placeCueAfterScratch(s); }
      }
    } else {
      if (scratch) { fouls.push('Cue ball potted'); s.shots++; }
      if (ev.firstHit === null) { fouls.push('No ball hit'); s.shots++; }
      if (eightPotted) {
        if (s.isBreak) { respotEight(s); notes.push('8-ball respotted'); }
        else {
          s.over = true;
          s.success = objectsLeft(s.balls) === 0 && !scratch;
          s.reason = s.success ? 'Table cleared!' : (scratch ? 'Scratched on the 8-ball' : '8-ball potted too early');
        }
      }
      if (!s.over && s.maxShots && s.shots >= s.maxShots) { s.over = true; s.success = false; s.reason = 'Out of shots'; }
      if (!s.over) {
        if (scratch) placeCueAfterScratch(s);
        s.ballInHand = fouls.length > 0;
        s.turn = (s.turn + 1) % s.players;
      }
    }
    s.kitchen = false;
    s.isBreak = false;
    s.lastShot = { shooter, fouls, potted, notes, firstHit: ev.firstHit, calledPocket };
    return s;
  }

  /** Shot clock expired: foul, opponent gets ball in hand. */
  function applyTimeout(prev) {
    const s = clone(prev);
    const shooter = s.turn;
    if (s.mode === 'pvp') s.turn = 1 - shooter;
    else { s.turn = (s.turn + 1) % s.players; s.shots++; if (s.maxShots && s.shots >= s.maxShots) { s.over = true; s.success = false; s.reason = 'Out of shots'; } }
    s.ballInHand = true; s.kitchen = s.isBreak;
    s.lastShot = { shooter, fouls: ['Time out'], potted: [], notes: [], firstHit: null };
    return s;
  }

  /** True when the shooter must nominate a pocket for the 8-ball before shooting (PvP only). */
  function needsCall(state, who) {
    return state.mode === 'pvp' && !state.isBreak && targetGroup(state, who) === 'eight';
  }

  return { groupOf, remaining, objectsLeft, newGame, applyShot, applyTimeout, targetGroup, needsCall };
});
