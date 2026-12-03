/* Deterministic 2D pool physics shared by server (authoritative) and browser (animation).
 * Only + - * / and sqrt are used inside the simulation loop so results match across JS engines. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PoolPhysics = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const W = 1000, H = 500, R = 13.5;
  const DT = 1 / 480;
  const MAX_SPEED = 2300, MIN_SPEED = 40;
  const MU_LIN = 85, MU_PROP = 0.42, STOP_SPEED = 3;
  const E_BALL = 0.97, E_RAIL = 0.8;
  const SPIN_FOLLOW = 0.5, SPIN_SIDE = 0.35, SPIN_DECAY = 0.7;
  const MAX_STEPS = 480 * 40;
  const CG = 34, SG = 25, JL = 20;
  const KITCHEN_X = W / 4;
  const FOOT = { x: W * 0.75, y: H / 2 };
  const HEAD = { x: W * 0.25, y: H / 2 };

  const POCKETS = [
    { x: -9, y: -9, r: 27 }, { x: W / 2, y: -21, r: 21 }, { x: W + 9, y: -9, r: 27 },
    { x: -9, y: H + 9, r: 27 }, { x: W / 2, y: H + 21, r: 21 }, { x: W + 9, y: H + 9, r: 27 }
  ];

  function seg(x1, y1, x2, y2) { return { x1, y1, x2, y2 }; }
  const SEGMENTS = [
    // rails
    seg(CG, 0, W / 2 - SG, 0), seg(W / 2 + SG, 0, W - CG, 0),
    seg(CG, H, W / 2 - SG, H), seg(W / 2 + SG, H, W - CG, H),
    seg(0, CG, 0, H - CG), seg(W, CG, W, H - CG),
    // corner jaws
    seg(CG, 0, CG - JL, -JL), seg(0, CG, -JL, CG - JL),
    seg(W - CG, 0, W - CG + JL, -JL), seg(W, CG, W + JL, CG - JL),
    seg(CG, H, CG - JL, H + JL), seg(0, H - CG, -JL, H - CG + JL),
    seg(W - CG, H, W - CG + JL, H + JL), seg(W, H - CG, W + JL, H - CG + JL),
    // side jaws
    seg(W / 2 - SG, 0, W / 2 - SG + 4, -JL), seg(W / 2 + SG, 0, W / 2 + SG - 4, -JL),
    seg(W / 2 - SG, H, W / 2 - SG + 4, H + JL), seg(W / 2 + SG, H, W / 2 + SG - 4, H + JL)
  ];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rack(seed) {
    const rnd = mulberry32(seed || 1);
    const dx = 2 * R * 0.866 + 0.2, dy = 2 * R + 0.2;
    const slots = [];
    for (let row = 0; row < 5; row++) {
      for (let j = 0; j <= row; j++) slots.push({ x: FOOT.x + row * dx, y: FOOT.y + (j - row / 2) * dy });
    }
    const assign = new Array(15).fill(0);
    assign[4] = 8;
    const solids = [1, 2, 3, 4, 5, 6, 7], stripes = [9, 10, 11, 12, 13, 14, 15];
    const shuffle = arr => { for (let i = arr.length - 1; i > 0; i--) { const k = Math.floor(rnd() * (i + 1)); [arr[i], arr[k]] = [arr[k], arr[i]]; } return arr; };
    shuffle(solids); shuffle(stripes);
    if (rnd() < 0.5) { assign[10] = solids.pop(); assign[14] = stripes.pop(); }
    else { assign[10] = stripes.pop(); assign[14] = solids.pop(); }
    const rest = shuffle(solids.concat(stripes));
    for (let i = 0; i < 15; i++) if (!assign[i]) assign[i] = rest.pop();
    const balls = [{ id: 0, x: HEAD.x, y: HEAD.y, potted: false }];
    for (let i = 0; i < 15; i++) balls.push({ id: assign[i], x: slots[i].x, y: slots[i].y, potted: false });
    balls.sort((a, b) => a.id - b.id);
    return balls;
  }

  function closestOnSeg(s, px, py) {
    const ex = s.x2 - s.x1, ey = s.y2 - s.y1;
    const len2 = ex * ex + ey * ey;
    let t = ((px - s.x1) * ex + (py - s.y1) * ey) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return { x: s.x1 + ex * t, y: s.y1 + ey * t };
  }

  function isValidCuePlacement(balls, x, y, kitchenOnly) {
    if (!isFinite(x) || !isFinite(y)) return false;
    if (x < R || x > W - R || y < R || y > H - R) return false;
    if (kitchenOnly && x > KITCHEN_X) return false;
    for (const b of balls) {
      if (b.id === 0 || b.potted) continue;
      const dx = b.x - x, dy = b.y - y;
      if (dx * dx + dy * dy < (2 * R + 0.5) * (2 * R + 0.5)) return false;
    }
    return true;
  }

  // Find a free spot near (x,y) for respotting a ball.
  function freeSpot(balls, x, y, ignoreId) {
    for (let k = 0; k < 600; k++) {
      // spiral search outward from (x, y)
      const ring = Math.ceil(Math.sqrt(k)), ang = k * 2.399963;
      const px = x + (k === 0 ? 0 : Math.cos(ang) * ring * R * 0.9);
      const py = y + (k === 0 ? 0 : Math.sin(ang) * ring * R * 0.9);
      if (px < R || px > W - R || py < R || py > H - R) continue;
      let ok = true;
      for (const b of balls) {
        if (b.potted || b.id === ignoreId) continue;
        const dx = b.x - px, dy = b.y - py;
        if (dx * dx + dy * dy < (2 * R + 0.5) * (2 * R + 0.5)) { ok = false; break; }
      }
      if (ok) return { x: px, y: py };
    }
    return { x, y };
  }

  /** Converts player input into initial velocities (done once, server side). */
  function prepareShot(shot, cueStats) {
    const stats = cueStats || { power: 1, spin: 1 };
    const angle = num(shot.angle, 0);
    const power = clamp(num(shot.power, 0), 0, 1);
    const speed = (MIN_SPEED + power * (MAX_SPEED - MIN_SPEED)) * clamp(num(stats.power, 1), 0.5, 1.5);
    let sx = clamp(num(shot.spinX, 0), -1, 1), sy = clamp(num(shot.spinY, 0), -1, 1);
    const mag = Math.sqrt(sx * sx + sy * sy);
    if (mag > 1) { sx /= mag; sy /= mag; }
    const sm = clamp(num(stats.spin, 1), 0.5, 2);
    const out = {
      vx: Math.round(Math.cos(angle) * speed * 1000) / 1000,
      vy: Math.round(Math.sin(angle) * speed * 1000) / 1000,
      spinX: Math.round(sx * sm * 1000) / 1000,
      spinY: Math.round(sy * sm * 1000) / 1000
    };
    if (shot.cueX != null && shot.cueY != null) { out.cueX = num(shot.cueX, HEAD.x); out.cueY = num(shot.cueY, HEAD.y); }
    return out;
  }

  /** Creates a steppable simulation from a prepared shot. */
  function createSim(balls, prepared, opts) {
    opts = opts || {};
    const bs = balls.map(b => ({ id: b.id, x: b.x, y: b.y, vx: 0, vy: 0, potted: !!b.potted }));
    const cue = bs.find(b => b.id === 0);
    if (prepared.cueX != null) { cue.x = prepared.cueX; cue.y = prepared.cueY; cue.potted = false; }
    cue.vx = prepared.vx; cue.vy = prepared.vy;
    let spinX = prepared.spinX || 0, spinY = prepared.spinY || 0, spinUsed = false;
    const events = { firstHit: null, pocketed: [], pockets: {}, railAfterContact: false, cushionHits: 0, ballHits: 0, steps: 0 };
    const emit = opts.onEvent || null;
    let done = false;

    function step() {
      if (done) return true;
      events.steps++;
      for (const b of bs) { if (!b.potted) { b.x += b.vx * DT; b.y += b.vy * DT; } }

      for (let i = 0; i < bs.length; i++) {
        const a = bs[i];
        if (a.potted) continue;
        for (let j = i + 1; j < bs.length; j++) {
          const b = bs[j];
          if (b.potted) continue;
          const dx = b.x - a.x, dy = b.y - a.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= 4 * R * R || d2 === 0) continue;
          const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
          const vrel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
          const overlap = (2 * R - d) / 2;
          a.x -= nx * overlap; a.y -= ny * overlap; b.x += nx * overlap; b.y += ny * overlap;
          if (vrel <= 0) continue;
          const cueBall = a.id === 0 ? a : b.id === 0 ? b : null;
          let pre = null;
          if (cueBall && !spinUsed) pre = { vx: cueBall.vx, vy: cueBall.vy };
          const jimp = (1 + E_BALL) / 2 * vrel;
          a.vx -= jimp * nx; a.vy -= jimp * ny; b.vx += jimp * nx; b.vy += jimp * ny;
          events.ballHits++;
          if (cueBall && events.firstHit === null) events.firstHit = (cueBall === a ? b.id : a.id);
          if (pre) {
            spinUsed = true;
            const ps = Math.sqrt(pre.vx * pre.vx + pre.vy * pre.vy);
            if (ps > 0 && spinY !== 0) {
              cueBall.vx += pre.vx * spinY * SPIN_FOLLOW;
              cueBall.vy += pre.vy * spinY * SPIN_FOLLOW;
            }
            spinY = 0;
          }
          if (emit) emit({ type: 'ball', strength: vrel });
        }
      }

      for (const b of bs) {
        if (b.potted) continue;
        for (let k = 0; k < SEGMENTS.length; k++) {
          const s = SEGMENTS[k];
          const p = closestOnSeg(s, b.x, b.y);
          const dx = b.x - p.x, dy = b.y - p.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= R * R || d2 === 0) continue;
          const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
          const vn = b.vx * nx + b.vy * ny;
          b.x = p.x + nx * R; b.y = p.y + ny * R;
          if (vn >= 0) continue;
          b.vx -= (1 + E_RAIL) * vn * nx; b.vy -= (1 + E_RAIL) * vn * ny;
          if (b.id === 0 && spinX !== 0) {
            b.vx += -ny * spinX * SPIN_SIDE * -vn; b.vy += nx * spinX * SPIN_SIDE * -vn;
            spinX *= 0.5;
          }
          events.cushionHits++;
          if (events.firstHit !== null) events.railAfterContact = true;
          if (emit) emit({ type: 'rail', strength: -vn });
        }
      }

      let moving = false;
      for (const b of bs) {
        if (b.potted) continue;
        for (let k = 0; k < POCKETS.length; k++) {
          const pk = POCKETS[k];
          const dx = b.x - pk.x, dy = b.y - pk.y;
          if (dx * dx + dy * dy < pk.r * pk.r) { pot(b, k); break; }
        }
        if (!b.potted && (b.x < -40 || b.x > W + 40 || b.y < -40 || b.y > H + 40)) pot(b, nearestPocket(b));
        if (b.potted) continue;
        const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
        if (sp > 0) {
          const ns = sp - (MU_LIN + MU_PROP * sp) * DT;
          if (ns <= STOP_SPEED) { b.vx = 0; b.vy = 0; }
          else { b.vx *= ns / sp; b.vy *= ns / sp; moving = true; }
        }
      }
      spinX *= 1 - SPIN_DECAY * DT; spinY *= 1 - SPIN_DECAY * DT;
      if (!moving || events.steps >= MAX_STEPS) {
        for (const b of bs) { b.vx = 0; b.vy = 0; }
        done = true;
      }
      return done;
    }

    function nearestPocket(b) {
      let best = 0, bd = Infinity;
      POCKETS.forEach((p, k) => { const ex = p.x - b.x, ey = p.y - b.y, d = ex * ex + ey * ey; if (d < bd) { bd = d; best = k; } });
      return best;
    }
    function pot(b, k) {
      b.potted = true; b.vx = 0; b.vy = 0;
      b.x = POCKETS[k].x; b.y = POCKETS[k].y;
      events.pocketed.push(b.id); events.pockets[b.id] = k;
      if (emit) emit({ type: 'pocket', id: b.id });
    }

    function run() { while (!step()) { /* loop */ } return result(); }
    function result() {
      return { events, balls: bs.map(b => ({ id: b.id, x: b.x, y: b.y, potted: b.potted })) };
    }
    return { balls: bs, events, step, run, result, isDone: () => done };
  }

  function simulate(balls, prepared) { return createSim(balls, prepared).run(); }

  /** Ray-cast for the aiming guideline. Returns the first ball or cushion hit. */
  function raycast(balls, x, y, dx, dy) {
    let best = null;
    for (const b of balls) {
      if (b.id === 0 || b.potted) continue;
      const fx = x - b.x, fy = y - b.y;
      const bb = fx * dx + fy * dy;
      const c = fx * fx + fy * fy - 4 * R * R;
      const disc = bb * bb - c;
      if (disc < 0) continue;
      const t = -bb - Math.sqrt(disc);
      if (t >= 0 && (!best || t < best.t)) best = { type: 'ball', t, ball: b, x: x + dx * t, y: y + dy * t };
    }
    const limit = best ? best.t : 2400;
    for (let t = 0; t < limit; t += 1) {
      const px = x + dx * t, py = y + dy * t;
      for (const s of SEGMENTS) {
        const p = closestOnSeg(s, px, py);
        const ex = px - p.x, ey = py - p.y;
        if (ex * ex + ey * ey < R * R) {
          const d = Math.sqrt(ex * ex + ey * ey) || 1;
          return { type: 'rail', t, x: px, y: py, nx: ex / d, ny: ey / d };
        }
      }
      let inPocket = false;
      for (const pk of POCKETS) if ((px - pk.x) ** 2 + (py - pk.y) ** 2 < pk.r * pk.r) inPocket = true;
      if (inPocket) return { type: 'pocket', t, x: px, y: py };
    }
    return best;
  }

  return {
    W, H, R, DT, CG, SG, JL, MAX_SPEED, MIN_SPEED, POCKETS, SEGMENTS, KITCHEN_X, FOOT, HEAD,
    rack, prepareShot, createSim, simulate, raycast, isValidCuePlacement, freeSpot, mulberry32
  };
});
