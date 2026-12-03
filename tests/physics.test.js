'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../shared/physics');

test('rack has 16 balls with no overlaps, 8-ball in the middle', () => {
  const balls = P.rack(42);
  assert.equal(balls.length, 16);
  assert.deepEqual(balls.map(b => b.id), [...Array(16).keys()]);
  for (let i = 0; i < balls.length; i++) for (let j = i + 1; j < balls.length; j++) {
    const d = Math.hypot(balls[i].x - balls[j].x, balls[i].y - balls[j].y);
    assert.ok(d >= 2 * P.R, `balls ${i},${j} overlap`);
  }
  const eight = balls.find(b => b.id === 8);
  assert.ok(Math.abs(eight.y - P.H / 2) < 0.01);
});

test('simulation is deterministic for the same prepared shot', () => {
  const balls = P.rack(7);
  const shot = P.prepareShot({ angle: 0.01, power: 1, spinX: 0.2, spinY: -0.3 });
  const a = P.simulate(balls, shot), b = P.simulate(balls, shot);
  assert.deepEqual(a, b);
});

test('pots a ball into a corner pocket and a side pocket', () => {
  const corner = P.simulate([{ id: 0, x: 300, y: 300 }, { id: 1, x: 100, y: 100 }], P.prepareShot({ angle: Math.atan2(-1, -1), power: 0.3 }));
  assert.deepEqual(corner.events.pocketed, [1]);
  assert.equal(corner.events.firstHit, 1);
  const side = P.simulate([{ id: 0, x: 500, y: 300 }, { id: 1, x: 500, y: 60 }], P.prepareShot({ angle: -Math.PI / 2, power: 0.3 }));
  assert.deepEqual(side.events.pocketed, [1]);
});

test('back spin draws the cue ball back, top spin follows through', () => {
  const setup = [{ id: 0, x: 300, y: 250 }, { id: 1, x: 500, y: 250 }];
  const draw = P.simulate(setup, P.prepareShot({ angle: 0, power: 0.25, spinY: -1 }));
  const follow = P.simulate(setup, P.prepareShot({ angle: 0, power: 0.25, spinY: 1 }));
  const contactX = 500 - 2 * P.R;
  assert.ok(draw.balls[0].x < contactX - 50, 'cue should come back from the contact point');
  assert.ok(follow.balls[0].x > 500, 'cue should follow');
});

test('cue-ball placement validation', () => {
  const balls = P.rack(1);
  assert.equal(P.isValidCuePlacement(balls, 200, 250, true), true);
  assert.equal(P.isValidCuePlacement(balls, 400, 250, true), false, 'outside kitchen');
  const b1 = balls.find(b => b.id === 1);
  assert.equal(P.isValidCuePlacement(balls, b1.x, b1.y, false), false, 'overlapping ball');
  assert.equal(P.isValidCuePlacement(balls, -5, 250, false), false, 'off table');
  assert.equal(P.isValidCuePlacement(balls, NaN, 250, false), false);
});

test('fuzz: balls never escape the table without being potted', () => {
  const rnd = P.mulberry32(99);
  let balls = P.rack(5);
  for (let i = 0; i < 120; i++) {
    const shot = P.prepareShot({ angle: rnd() * Math.PI * 2, power: rnd(), spinX: rnd() * 2 - 1, spinY: rnd() * 2 - 1 });
    const res = P.simulate(balls, shot);
    for (const b of res.balls) {
      if (b.potted) continue;
      assert.ok(b.x >= -1 && b.x <= P.W + 1 && b.y >= -1 && b.y <= P.H + 1, `ball ${b.id} escaped at ${b.x},${b.y}`);
    }
    balls = res.balls.map(b => ({ ...b }));
    const cue = balls.find(b => b.id === 0);
    if (cue.potted) { cue.potted = false; const s = P.freeSpot(balls, P.HEAD.x, P.HEAD.y, 0); cue.x = s.x; cue.y = s.y; }
    if (balls.filter(b => !b.potted).length < 3) balls = P.rack(i + 10);
  }
});

test('raycast finds the first ball on the aim line', () => {
  const balls = [{ id: 0, x: 100, y: 250 }, { id: 3, x: 400, y: 250 }, { id: 4, x: 700, y: 250 }];
  const hit = P.raycast(balls, 100, 250, 1, 0);
  assert.equal(hit.type, 'ball');
  assert.equal(hit.ball.id, 3);
  assert.ok(Math.abs(hit.x - (400 - 2 * P.R)) < 0.01);
});

test('prepareShot clamps power and spin, honours cue stats', () => {
  const s = P.prepareShot({ angle: 0, power: 5, spinX: 3, spinY: 3 }, { power: 1, spin: 1 });
  assert.ok(s.vx <= P.MAX_SPEED + 0.01);
  assert.ok(Math.hypot(s.spinX, s.spinY) <= 1.0001);
  const strong = P.prepareShot({ angle: 0, power: 1 }, { power: 1.1, spin: 1 });
  assert.ok(strong.vx > s.vx);
});
