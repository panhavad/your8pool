'use strict';
/* Computer opponent / partner. It plans shots with the same deterministic physics and rules the server
 * uses (so it never "cheats" the simulation), then adds human-like aim and power error by skill. */
const P = require('../shared/physics');
const Rules = require('../shared/rules');
const C = require('../shared/constants');

const NAMES = [
  'Sok Dara', 'Chan Sophea', 'Kim Vannak', 'Heng Rithy', 'Chhun Bopha', 'Long Piseth', 'Meas Sokha', 'Tep Visal',
  'Ouk Kosal', 'Phan Sreymom', 'Ly Chenda', 'Mao Sambath', 'Nuon Leakhena', 'Keo Pisey', 'Seng Rotha', 'Touch Narin',
  'Prak Sovann', 'Hun Sreyneang', 'Yim Bunthoeun', 'Vann Molyka', 'Chea Panha', 'Lim Sothea', 'Pen Socheat', 'Khiev Ratana',
  'Daniel Hayes', 'Lucas Martin', 'Emma Collins', 'Kenji Sato', 'Tran Minh Duc', 'Arun Patel', 'Nattapong Srisuk', 'Marco Rossi',
  'Sophie Laurent', 'James Walker', 'Liam O\'Connor', 'Mei Lin', 'Park Ji-ho', 'Nguyen Thi Lan', 'Carlos Mendes', 'Anna Kowalska'
];

const { R, W, H } = P;
// aim points just inside each pocket mouth (same order as P.POCKETS)
const AIM = [{ x: 3, y: 3 }, { x: W / 2, y: -8 }, { x: W - 3, y: 3 }, { x: 3, y: H - 3 }, { x: W / 2, y: H + 8 }, { x: W - 3, y: H - 3 }];
const K = 85 / 0.42; // friction constants from physics.js (MU_LIN / MU_PROP)

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
function gauss(rnd) { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
const stopDist = v => (v - K * Math.log(1 + v / K)) / 0.42;
function speedFor(dist) { let lo = 0, hi = 6000; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (stopDist(m) < dist) lo = m; else hi = m; } return hi; }

/** True if the corridor from a to b (width 2·rad) is free of balls not listed in `ignore`. */
function clear(balls, ax, ay, bx, by, ignore, rad = 2 * R - 1) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  if (!L2) return true;
  for (const b of balls) {
    if (b.potted || ignore.includes(b.id)) continue;
    const t = clamp(((b.x - ax) * dx + (b.y - ay) * dy) / L2, 0, 1);
    const px = ax + dx * t - b.x, py = ay + dy * t - b.y;
    if (px * px + py * py < rad * rad) return false;
  }
  return true;
}

function legalTargets(state, who) {
  const tg = Rules.targetGroup(state, who);
  const live = state.balls.filter(b => !b.potted && b.id !== 0);
  if (tg === 'eight') return live.filter(b => b.id === 8);
  if (tg === 'solids' || tg === 'stripes') return live.filter(b => Rules.groupOf(b.id) === tg);
  return live.filter(b => b.id !== 8);
}

/** Geometric pot candidates (ghost-ball aiming) from a cue position, best first. */
function potCandidates(balls, cue, targets, cuePower = 1) {
  const out = [];
  for (const t of targets) {
    for (let k = 0; k < 6; k++) {
      const a = AIM[k];
      let ux = a.x - t.x, uy = a.y - t.y;
      const dTP = Math.hypot(ux, uy); ux /= dTP; uy /= dTP;
      if ((k === 1 || k === 4) && Math.abs(uy) < 0.42) continue; // too shallow for a side pocket
      const gx = t.x - ux * 2 * R, gy = t.y - uy * 2 * R;
      if (gx < R - 1 || gx > W - R + 1 || gy < R - 1 || gy > H - R + 1) continue;
      let vx = gx - cue.x, vy = gy - cue.y;
      const dCG = Math.hypot(vx, vy);
      if (dCG < 2) continue;
      vx /= dCG; vy /= dCG;
      const cut = vx * ux + vy * uy;
      if (cut < 0.3) continue;
      if (!clear(balls, cue.x, cue.y, gx, gy, [0, t.id])) continue;
      if (!clear(balls, t.x, t.y, a.x, a.y, [0, t.id])) continue;
      // speed the object ball needs (with margin), then what the cue ball needs to arrive with it
      const vo = speedFor(dTP + 70) * 1.12;
      const vc = vo / (cut * 0.985);
      const v0 = speedFor(stopDist(vc) + dCG);
      const power = clamp((v0 / cuePower - P.MIN_SPEED) / (P.MAX_SPEED - P.MIN_SPEED), 0.08, 1);
      const score = cut * cut * cut / (1 + dCG / 700 + dTP / 450) * (power > 0.95 ? 0.6 : 1);
      out.push({ angle: Math.atan2(vy, vx), power, target: t.id, pocket: k, score });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

function bestScore(balls, cue, targets) { const c = potCandidates(balls, cue, targets); return c.length ? c[0].score : 0; }

/** Simulates a shot and scores the outcome for player `idx`. */
function evaluate(state, idx, cue, shot, calledPocket) {
  const prepared = P.prepareShot(shot, cue);
  const res = P.simulate(state.balls.map(b => ({ ...b })), prepared);
  const ns = Rules.applyShot(state, res, { calledPocket });
  if (ns.over) {
    const good = state.mode === 'pvp' ? ns.winner === idx : ns.success;
    return good ? 1000 : -1000;
  }
  const fouls = ns.lastShot.fouls.length;
  const potted = ns.lastShot.potted.length;
  const cueBall = ns.balls.find(b => b.id === 0);
  let s = fouls ? -300 : 0;
  if (state.mode === 'pvp') {
    if (ns.turn === idx) s += 200 + 80 * bestScore(ns.balls, cueBall, legalTargets(ns, idx));
    else s -= 120 * (ns.ballInHand ? 1 : bestScore(ns.balls, cueBall, legalTargets(ns, ns.turn)));
  } else {
    if (!fouls) s += 200 * potted;
    s += 60 * bestScore(ns.balls, cueBall, legalTargets(ns, ns.turn));
  }
  return s;
}

function nearestPocket(b) {
  let best = 0, bd = Infinity;
  AIM.forEach((p, k) => { const d = (p.x - b.x) ** 2 + (p.y - b.y) ** 2; if (d < bd) { bd = d; best = k; } });
  return best;
}

/**
 * Plans a shot for player `idx`.
 * skill.aimSd: std-dev of the aim error in radians; skill.powerSd: relative power error.
 * Returns the socket payload: { angle, power, spinX, spinY, cueX?, cueY?, calledPocket? }.
 */
function plan(state, idx, cue, skill, rnd = Math.random, budgetMs = 220) {
  const t0 = Date.now();
  const cueStats = cue || C.CUES[0];
  const cur = state.balls.find(b => b.id === 0);
  const noisy = shot => ({
    ...shot,
    angle: shot.angle + gauss(rnd) * skill.aimSd,
    power: clamp(shot.power * (1 + gauss(rnd) * skill.powerSd), 0.05, 1)
  });

  if (state.isBreak) {
    let cx = P.KITCHEN_X - 6 - rnd() * 40, cy = H / 2 + (rnd() - 0.5) * 140;
    if (!P.isValidCuePlacement(state.balls, cx, cy, true)) { cx = P.HEAD.x; cy = P.HEAD.y; }
    const angle = Math.atan2(P.FOOT.y - cy, P.FOOT.x - cx);
    return { ...noisy({ angle, power: 0.9 + rnd() * 0.1 }), spinX: 0, spinY: 0, cueX: cx, cueY: cy };
  }

  const targets = legalTargets(state, idx);
  const needCall = Rules.needsCall(state, idx);

  // candidate cue positions: the current one, or (ball in hand) straight-in spots behind each ghost ball plus random spots
  const spots = [];
  if (state.ballInHand) {
    for (const t of targets) {
      for (let k = 0; k < 6; k++) {
        const a = AIM[k];
        const d = Math.hypot(a.x - t.x, a.y - t.y), ux = (a.x - t.x) / d, uy = (a.y - t.y) / d;
        for (const back of [90, 170]) {
          const x = t.x - ux * (2 * R + back), y = t.y - uy * (2 * R + back);
          if (P.isValidCuePlacement(state.balls, x, y, state.kitchen)) spots.push({ x, y });
        }
      }
    }
    for (let i = 0; i < 30; i++) {
      const x = R + rnd() * ((state.kitchen ? P.KITCHEN_X : W - R) - R), y = R + rnd() * (H - 2 * R);
      if (P.isValidCuePlacement(state.balls, x, y, state.kitchen)) spots.push({ x, y });
    }
    if (!spots.length) spots.push({ x: cur.x, y: cur.y });
  } else spots.push({ x: cur.x, y: cur.y });

  const others = state.balls.filter(b => b.id !== 0);
  let cands = [];
  for (const sp of spots) {
    for (const c of potCandidates(others, sp, targets, cueStats.power)) cands.push({ ...c, sp });
  }
  cands.sort((a, b) => b.score - a.score);
  cands = cands.slice(0, 8);

  // safety options: full-ball hits on each legal ball at two speeds
  const sp0 = spots[0];
  const safeties = [];
  for (const t of targets) {
    if (!clear(others, sp0.x, sp0.y, t.x, t.y, [0, t.id], 2 * R - 2)) continue;
    const angle = Math.atan2(t.y - sp0.y, t.x - sp0.x);
    for (const power of [0.3, 0.5]) safeties.push({ angle, power, target: t.id, pocket: nearestPocket(t), sp: sp0, safety: true });
  }
  if (!safeties.length && targets.length) {
    const t = targets[Math.floor(rnd() * targets.length)];
    safeties.push({ angle: Math.atan2(t.y - sp0.y, t.x - sp0.x), power: 0.55, target: t.id, pocket: nearestPocket(t), sp: sp0, safety: true });
  }

  const trials = [];
  for (const c of cands) for (const f of [1, 0.85, 1.25]) trials.push({ ...c, power: clamp(c.power * f, 0.06, 1), spinY: 0 });
  for (const c of cands.slice(0, 3)) for (const sy of [0.45, -0.45]) trials.push({ ...c, spinY: sy });
  trials.push(...safeties.map(s => ({ ...s, spinY: 0 })));

  let best = null;
  for (const tr of trials) {
    if (best && Date.now() - t0 > budgetMs) break;
    const stateAt = state.ballInHand ? { ...state, balls: state.balls.map(b => b.id === 0 ? { ...b, x: tr.sp.x, y: tr.sp.y, potted: false } : b) } : state;
    const shot = { angle: tr.angle, power: tr.power, spinX: 0, spinY: tr.spinY };
    const called = needCall ? tr.pocket : null;
    const s = evaluate(stateAt, idx, cueStats, shot, called) + (tr.safety ? 0 : tr.score * 20);
    if (!best || s > best.s) best = { s, tr, called };
  }
  if (!best) {
    // nothing legal at all (should not happen): tap toward the table centre
    return { angle: Math.atan2(H / 2 - cur.y, W / 2 - cur.x), power: 0.4, spinX: 0, spinY: 0 };
  }
  const { tr, called } = best;
  const out = { ...noisy({ angle: tr.angle, power: tr.power }), spinX: 0, spinY: tr.spinY };
  if (state.ballInHand) { out.cueX = tr.sp.x; out.cueY = tr.sp.y; }
  if (needCall) out.calledPocket = called;
  return out;
}

/** Skill model: lower aim error at higher level, with a little personality per bot. */
function skillFor(level, rnd = Math.random) {
  const base = clamp(0.005 - level * 0.0003, 0.0012, 0.005);
  return { aimSd: base * (0.85 + rnd() * 0.35), powerSd: 0.035 + rnd() * 0.03 };
}

function cueFor(level, rnd = Math.random) {
  const maxPrice = level < 3 ? 1000 : level < 6 ? 5000 : level < 10 ? 20000 : 100000;
  const pool = C.CUES.filter(c => c.price <= maxPrice);
  return pool[Math.floor(Math.pow(rnd(), 0.7) * pool.length)] || C.CUES[0];
}

function pickName(taken, rnd = Math.random) {
  const free = NAMES.filter(n => !taken.has(n.toLowerCase()));
  const list = free.length ? free : NAMES;
  return list[Math.floor(rnd() * list.length)];
}

module.exports = { NAMES, plan, skillFor, cueFor, pickName, legalTargets, potCandidates };
