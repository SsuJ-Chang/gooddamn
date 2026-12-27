const { fibonacci } = require('../votingPatterns');

const MAX_ROOMS = 30;
const MAX_USERS = 10;
const ROOM_DURATION_MS = 2 * 60 * 60 * 1000;
const BAN_DURATION_MS = 60 * 1000;
const VOTING_VALUES = Object.freeze([...fibonacci]);

function uniqueRoomName(name, existingNames) {
  let candidate = name;
  for (let suffix = 2; existingNames.has(candidate); suffix++) candidate = `${name} - ${suffix}`;
  return candidate;
}

function createRoomState({ id, name, ownerId, maxUsers, now }) {
  return {
    id, name, owner: ownerId, maxUsers: maxUsers ?? MAX_USERS,
    users: new Map(), votesVisible: false, roundId: 1,
    createdAt: now, expiresAt: now + ROOM_DURATION_MS,
  };
}

const isRoomExpired = (room, now) => room.expiresAt <= now;
const isRoomFull = room => room.users.size >= room.maxUsers;
const isRoomMember = (room, memberId) => Boolean(room?.users.has(memberId));
const isRoomOwner = (room, memberId) => Boolean(room && room.owner === memberId);
const canKickRoomMember = (room, memberId, targetId) =>
  isRoomOwner(room, memberId) && targetId !== memberId && isRoomMember(room, targetId);
const isAdminSessionActive = (expiresAt, now) => expiresAt > now;

function addRoomMember(room, memberId, name) {
  room.users.set(memberId, { name, vote: null });
}

function removeRoomMember(room, memberId) {
  if (!room.users.delete(memberId)) return false;
  if (room.users.size && isRoomOwner(room, memberId)) room.owner = room.users.keys().next().value;
  return true;
}

function roomView(room, viewerId) {
  return {
    id: room.id, name: room.name, owner: room.owner, maxUsers: room.maxUsers,
    votesVisible: room.votesVisible, votingPattern: 'fibonacci', votingValues: VOTING_VALUES,
    roundId: room.roundId, createdAt: room.createdAt, expiresAt: room.expiresAt,
    users: Object.fromEntries([...room.users].map(([id, user]) => [id, {
      id, name: user.name, hasVoted: user.vote !== null,
      vote: room.votesVisible || id === viewerId ? user.vote : null,
    }])),
  };
}

function adminRoomView(room) {
  return {
    id: room.id, name: room.name, owner: room.owner, createdAt: room.createdAt,
    expiresAt: room.expiresAt, maxUsers: room.maxUsers,
    users: Object.fromEntries([...room.users].map(([id, user]) => [id, { id, name: user.name }])),
  };
}

module.exports = {
  MAX_ROOMS, MAX_USERS, ROOM_DURATION_MS, BAN_DURATION_MS, VOTING_VALUES,
  uniqueRoomName, createRoomState, isRoomExpired, isRoomFull, isRoomMember, isRoomOwner,
  canKickRoomMember, isAdminSessionActive, addRoomMember, removeRoomMember, roomView, adminRoomView,
};
