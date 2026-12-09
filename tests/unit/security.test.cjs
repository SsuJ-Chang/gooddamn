const assert = require('node:assert/strict');
const { test } = require('node:test');
const { getClientAddress, RateLimiter } = require('../../server/security');

function testSecurityHelpers() {
  const req = { socket: { remoteAddress: '::ffff:127.0.0.1' },
    headers: { 'x-forwarded-for': '198.51.100.10, 203.0.113.20' } };
  assert.equal(getClientAddress(req, false), '127.0.0.1');
  assert.equal(getClientAddress(req, true), '203.0.113.20');
  assert.equal(getClientAddress({ ...req, headers: { 'x-forwarded-for': 'invalid' } }, true), '127.0.0.1');
  const limiter = new RateLimiter(1);
  assert.equal(limiter.allow('a', 2, 1000, 0), true);
  assert.equal(limiter.allow('a', 2, 1000, 1), true);
  assert.equal(limiter.allow('a', 2, 1000, 2), false);
  assert.equal(limiter.allow('b', 2, 1000, 2), false);
  assert.equal(limiter.allow('b', 2, 1000, 1001), true);
}

test('trusted proxy and bounded rate limiter', testSecurityHelpers);

test('validates UUID, user ID, payload, round and optional boundaries', () => {
  const { isRoomId, isUserId, isText, isPayload, optional, validRound } = require('../../server/security');
  assert.equal(isRoomId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isRoomId('550e8400-e29b-11d4-a716-446655440000'), false);
  for (const value of [null, {}, [], 'constructor', '__proto__']) assert.equal(isRoomId(value), false);
  assert.equal(isUserId('a'.repeat(128)), true);
  for (const value of ['', 'a'.repeat(129), 'a b', 'a/b', null]) assert.equal(isUserId(value), false);
  assert.equal(isText('x'.repeat(200)), true);
  assert.equal(isText('x'.repeat(201)), false);
  assert.equal(isPayload({}), true);
  for (const value of [null, [], Object.create(null), Object.create({ inherited: true })]) assert.equal(isPayload(value), false);
  for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1']) assert.equal(validRound(value), false);
  assert.equal(validRound(Number.MAX_SAFE_INTEGER), true);
  assert.equal(optional(undefined, isText), true);
  assert.equal(optional(null, isText), false);
});

test('rate limiter resets at exact boundary and releases deleted keys', () => {
  const limiter = new RateLimiter(2);
  assert.equal(limiter.allow('a', 1, 100, 0), true);
  assert.equal(limiter.allow('a', 1, 100, 99), false);
  assert.equal(limiter.allow('a', 1, 100, 100), true);
  assert.equal(limiter.allow('b', 1, 100, 100), true);
  assert.equal(limiter.allow('c', 1, 100, 100), false);
  limiter.delete('a');
  assert.equal(limiter.allow('c', 1, 100, 100), true);
  limiter.cleanup(200);
  assert.equal(limiter.entries.size, 0);
});

test('malformed forwarded headers fall back; IPv6 survives normalization', () => {
  const req = { socket: { remoteAddress: '2001:db8::1' }, headers: {} };
  for (const forwarded of [undefined, '', 'not-an-ip', ['192.0.2.1'], '192.0.2.1, unknown']) {
    req.headers['x-forwarded-for'] = forwarded;
    assert.equal(getClientAddress(req, true), '2001:db8::1');
  }
  req.headers['x-forwarded-for'] = '192.0.2.1, ::ffff:192.0.2.2';
  assert.equal(getClientAddress(req, true), '192.0.2.2');
  assert.equal(getClientAddress({}, false), 'unknown');
});
