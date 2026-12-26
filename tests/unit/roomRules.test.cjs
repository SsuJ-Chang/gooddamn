const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  MAX_USERS, ROOM_DURATION_MS, uniqueRoomName, createRoomState, isRoomExpired, isRoomFull,
  addRoomMember, removeRoomMember, canKickRoomMember, isAdminSessionActive, roomView, adminRoomView,
} = require('../../server/domain/roomRules');
const { castVote, revealVotes, resetVotes } = require('../../server/domain/votingRules');

function sampleRoom(maxUsers) {
  const room = createRoomState({ id: 'test-room', name: 'Planning', ownerId: 'host', maxUsers, now: 1000 });
  addRoomMember(room, 'host', 'Host');
  addRoomMember(room, 'guest', 'Guest');
  return room;
}

test('shared room rules preserve capacity, expiry, and ownership transfer', () => {
  const room = sampleRoom(2);
  assert.equal(sampleRoom().maxUsers, MAX_USERS);
  assert.equal(uniqueRoomName('Planning', new Set(['Planning', 'Planning - 2'])), 'Planning - 3');
  assert.equal(isRoomFull(room), true);
  assert.equal(room.expiresAt, room.createdAt + ROOM_DURATION_MS);
  assert.equal(isRoomExpired(room, room.expiresAt - 1), false);
  assert.equal(isRoomExpired(room, room.expiresAt), true);

  assert.equal(canKickRoomMember(room, 'host', 'guest'), true);
  assert.equal(canKickRoomMember(room, 'host', 'host'), false);
  assert.equal(canKickRoomMember(room, 'guest', 'host'), false);
  assert.equal(removeRoomMember(room, 'host'), true);
  assert.equal(removeRoomMember(room, 'host'), false);
  assert.equal(room.owner, 'guest');
  assert.equal(isRoomFull(room), false);
});

test('shared voting rules enforce member permissions, vote visibility, and round transitions', () => {
  const room = sampleRoom();
  assert.equal(castVote(room, 'visitor', { roundId: 1, vote: '5' }).code, 'FORBIDDEN');
  assert.equal(castVote(room, 'guest', { roundId: 1, vote: 5 }).code, 'INVALID_REQUEST');
  assert.deepEqual(castVote(room, 'guest', { roundId: 1, vote: '5' }), { success: true, changed: true });
  assert.equal(roomView(room, 'guest').users.guest.vote, '5');
  assert.deepEqual(roomView(room, 'host').users.guest, { id: 'guest', name: 'Guest', hasVoted: true, vote: null });
  assert.equal(revealVotes(room, 'guest', { roundId: 1 }).code, 'FORBIDDEN');
  assert.equal(resetVotes(room, 'guest', { roundId: 1 }).code, 'FORBIDDEN');

  assert.deepEqual(revealVotes(room, 'host', { roundId: 1 }), { success: true, changed: true });
  assert.deepEqual(revealVotes(room, 'host', { roundId: 1 }), { success: true, changed: false });
  assert.equal(roomView(room, 'host').users.guest.vote, '5');
  assert.equal(castVote(room, 'guest', { roundId: 1, vote: '8' }).code, 'ROUND_CLOSED');

  assert.deepEqual(resetVotes(room, 'host', { roundId: 1 }), { success: true, changed: true });
  assert.equal(room.roundId, 2);
  assert.equal(room.votesVisible, false);
  assert.equal(roomView(room, 'guest').users.guest.hasVoted, false);
  assert.equal(resetVotes(room, 'host', { roundId: 1 }).code, 'ROUND_CLOSED');
  assert.equal(castVote(room, 'guest', { roundId: 1, vote: '8' }).code, 'ROUND_CLOSED');
});

test('admin view omits ballots and session permission uses the exact expiry boundary', () => {
  const room = sampleRoom();
  castVote(room, 'guest', { roundId: 1, vote: '?' });
  revealVotes(room, 'host', { roundId: 1 });
  assert.deepEqual(adminRoomView(room).users.guest, { id: 'guest', name: 'Guest' });
  assert.equal(isAdminSessionActive(2000, 1999), true);
  assert.equal(isAdminSessionActive(2000, 2000), false);
  assert.equal(isAdminSessionActive(undefined, 1999), false);
});
