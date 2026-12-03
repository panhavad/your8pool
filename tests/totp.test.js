'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const totp = require('../server/totp');

test('base32 round trip', () => {
  const buf = Buffer.from('12345678901234567890');
  assert.deepEqual(totp.base32Decode(totp.base32Encode(buf)), buf);
});

test('RFC 6238 SHA1 test vectors (6-digit truncation)', () => {
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(totp.generate(secret, 59 * 1000), '287082');
  assert.equal(totp.generate(secret, 1111111109 * 1000), '081804');
  assert.equal(totp.generate(secret, 1234567890 * 1000), '005924');
});

test('verify accepts current code, +-1 window, rejects replay and garbage', () => {
  const s = totp.generateSecret();
  const now = Date.now();
  const code = totp.generate(s, now);
  const step = totp.verify(s, code, 0, now);
  assert.ok(step > 0);
  assert.equal(totp.verify(s, code, step, now), -1, 'replay rejected');
  assert.ok(totp.verify(s, totp.generate(s, now - 30000), 0, now) > 0, 'previous window ok');
  assert.equal(totp.verify(s, totp.generate(s, now - 120000), 0, now), -1, 'old code rejected');
  assert.equal(totp.verify(s, 'abcdef', 0, now), -1);
  assert.equal(totp.verify(s, '', 0, now), -1);
});
