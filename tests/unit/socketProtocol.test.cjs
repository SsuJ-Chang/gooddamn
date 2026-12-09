const assert = require('node:assert/strict');
const { test } = require('node:test');
process.env.CLIENT_ORIGIN = 'https://gooddamn.test';
const {
  normalizeName, createPayload, joinPayload, roundPayload, kickPayload,
  emptyPayload, namePayload, reject,
} = require('../../server/socketProtocol');
const roomId = '550e8400-e29b-41d4-a716-446655440000';

test('room creation and voting payload boundaries', () => {
  for (const maxUsers of [1, 10]) assert.equal(createPayload({ maxUsers }), true);
  for (const maxUsers of [0, 11, 1.5, '2', null]) assert.equal(createPayload({ maxUsers }), false);
  assert.equal(createPayload({ roomName: 'a'.repeat(201) }), false);
  assert.equal(joinPayload({ roomId }), true);
  assert.equal(joinPayload({ roomId, userName: null }), false);
  assert.equal(roundPayload({ roomId, roundId: 1 }), true);
  assert.equal(roundPayload({ roomId, roundId: '1' }), false);
  assert.equal(kickPayload({ roomId, targetSocketId: '__proto__' }), true);
  assert.equal(kickPayload({ roomId, targetSocketId: 'bad id' }), false);
  assert.equal(emptyPayload(null), true);
  assert.equal(emptyPayload({}), false);
  assert.equal(namePayload({ name: '   ' }), false);
});

test('name normalization strips control characters and preserves Unicode code points', () => {
  assert.equal(normalizeName('  A\u0000B  '), 'AB');
  assert.equal(normalizeName('  '), 'Guest');
  assert.equal(normalizeName('😀'.repeat(21)), '😀'.repeat(20));
});

test('errors retain acknowledgment and legacy event response format', () => {
  const events = [];
  const socket = { emit: (...args) => events.push(args) };
  const expected = { success: false, code: 'FORBIDDEN', message: 'Denied' };
  let ack;
  assert.equal(reject(socket, 'vote', response => { ack = response; }, 'Denied', 'FORBIDDEN'), false);
  assert.deepEqual(ack, expected);
  assert.equal(events.length, 0);
  reject(socket, 'vote', null, 'Denied', 'FORBIDDEN');
  reject(socket, 'adminGetData', null, 'Denied', 'FORBIDDEN');
  assert.deepEqual(events, [['roomError', expected], ['adminError', expected]]);
});
