'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../shared/constants');

test('venues are Cambodian provinces with temples, sorted by stake', () => {
  assert.equal(C.TABLES.length, 8);
  for (const t of C.TABLES) {
    assert.ok(t.province && t.temple && t.provinceKm && t.templeKm, t.id);
    assert.match(t.provinceKm + t.templeKm, /[\u1780-\u17FF]/, 'Khmer script names');
    assert.match(t.felt, /^#[0-9a-f]{6}$/i);
  }
  const fees = C.TABLES.map(t => t.fee);
  assert.deepEqual(fees, [...fees].sort((a, b) => a - b));
  assert.equal(C.getTable('angkor_wat').temple, 'Angkor Wat');
});

test('legacy table ids still resolve with the same entry fee (backward compatible)', () => {
  const legacyFees = { downtown: 50, london: 100, sydney: 500, moscow: 2500, tokyo: 10000, vegas: 50000 };
  for (const [id, fee] of Object.entries(legacyFees)) {
    const t = C.getTable(id);
    assert.ok(t, id);
    assert.equal(t.fee, fee, id);
  }
  assert.equal(C.getTable('nope'), null);
});

test('cue Time stat extends the shot clock; old cue ids are kept', () => {
  assert.deepEqual(C.CUES.map(c => c.id), ['standard', 'oak', 'viper', 'dragon', 'legend']);
  assert.equal(C.turnSecondsFor(C.getCue('standard')), C.TURN_SECONDS);
  assert.equal(C.turnSecondsFor(C.getCue('legend')), C.TURN_SECONDS + 5);
  assert.equal(C.turnSecondsFor({ time: 999 }), C.TURN_SECONDS + 10, 'capped');
  assert.equal(C.turnSecondsFor(null), C.TURN_SECONDS);
});

test('Spin & Win wheel values stay within the daily range', () => {
  for (const v of C.DAILY_WHEEL) assert.ok(v >= C.DAILY.min && v <= C.DAILY.max);
});

test('every venue has a bundled photo with a Creative Commons credit', () => {
  const fs = require('node:fs'), path = require('node:path');
  for (const t of C.TABLES) {
    const file = path.join(__dirname, '..', 'public', t.photo);
    assert.ok(fs.existsSync(file), `${t.id} photo missing`);
    assert.ok(fs.statSync(file).size > 20000, `${t.id} photo too small`);
    assert.ok(t.credit && t.credit.author, `${t.id} author`);
    assert.match(t.credit.license, /^CC BY(-SA)? [34]\.0$/);
    assert.match(t.credit.source, /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
  }
});
