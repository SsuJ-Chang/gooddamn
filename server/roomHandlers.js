const { logger } = require('./logger');
const { v4: uuidv4 } = require('uuid');
const { MAX_ROOMS, uniqueRoomName, createRoomState, isRoomFull, isRoomMember, canKickRoomMember } = require('./domain/roomRules');
const { castVote, revealVotes, resetVotes } = require('./domain/votingRules');
const { normalizeName, respond, reject, roomPayload, roundPayload, namePayload, createPayload, joinPayload, kickPayload } = require('./socketProtocol');

function registerRoomHandlers(socket, onEvent, roomService, roomCreations) {
  const { rooms, getRoom, roomView, broadcastRoom, addMember, removeMember, kickMember, isRoomBanned, cleanupExpiredRooms } = roomService;
  const { address } = socket.data;

  onEvent(socket, 'register', namePayload, ({ name }, callback) => {
    socket.data.name = normalizeName(name);
    respond(callback, { success: true });
  });

  onEvent(socket, 'checkRoom', roomPayload, ({ roomId }, callback) => {
    const room = getRoom(roomId);
    const result = room
      ? { roomId, exists: true, roomData: { id: room.id, name: room.name } }
      : { roomId, exists: false };
    socket.emit('roomCheckResult', result);
    respond(callback, { success: true, ...result });
  });

  onEvent(socket, 'createRoom', createPayload, ({ roomName, maxUsers, userName }, callback) => {
    if (socket.data.roomId) getRoom(socket.data.roomId);
    if (socket.data.roomId) {
      return reject(socket, 'createRoom', callback, 'Leave your current room first.', 'ALREADY_IN_ROOM');
    }
    if (!socket.data.name && userName?.trim()) socket.data.name = normalizeName(userName);
    if (!socket.data.name) return reject(socket, 'createRoom', callback, 'Name is required.');
    if (!roomCreations.allow(address, 5, 60000)) {
      return reject(socket, 'createRoom', callback, 'Too many room creations. Try again later.', 'RATE_LIMITED');
    }
    cleanupExpiredRooms();
    if (rooms.size >= MAX_ROOMS) return reject(socket, 'createRoom', callback, 'Room limit reached.', 'ROOM_LIMIT');
    const id = uuidv4();
    const name = normalizeName(roomName, 'New Room');
    const existing = new Set([...rooms.values()].map(room => room.name));
    const room = createRoomState({
      id, name: uniqueRoomName(name, existing), ownerId: socket.id, maxUsers, now: Date.now(),
    });
    // Join the creator before publishing the room; failed creation cannot
    // consume an empty room slot.
    addMember(room, socket);
    rooms.set(id, room);
    logger.record('room_created');
    broadcastRoom(room);
    respond(callback, { success: true, roomId: id });
  });

  onEvent(socket, 'joinRoom', joinPayload, ({ roomId, userName }, callback) => {
    if (socket.data.roomId) getRoom(socket.data.roomId);
    const room = getRoom(roomId);
    if (!room) return reject(socket, 'joinRoom', callback, 'Join failed.', 'ROOM_NOT_FOUND');
    if (isRoomMember(room, socket.id)) {
      socket.emit('roomStateUpdated', roomView(room, socket.id));
      return respond(callback, { success: true, roomId });
    }
    if (socket.data.roomId) {
      return reject(socket, 'joinRoom', callback, 'Leave your current room first.', 'ALREADY_IN_ROOM');
    }
    if (!socket.data.name && userName?.trim()) socket.data.name = normalizeName(userName);
    if (!socket.data.name) return reject(socket, 'joinRoom', callback, 'Name is required.');
    if (isRoomFull(room)) return reject(socket, 'joinRoom', callback, 'Room is full.', 'ROOM_FULL');
    if (isRoomBanned(roomId, socket.data.name, address)) {
      return reject(socket, 'joinRoom', callback, 'Access denied.', 'BANNED');
    }
    addMember(room, socket);
    broadcastRoom(room);
    respond(callback, { success: true, roomId });
  });

  onEvent(socket, 'leaveRoom', roomPayload, ({ roomId }, callback) => {
    const room = getRoom(roomId);
    if (!isRoomMember(room, socket.id)) return reject(socket, 'leaveRoom', callback, 'Not a room member.', 'FORBIDDEN');
    removeMember(room, socket.id);
    respond(callback, { success: true });
  });

  onEvent(socket, 'kickUser', kickPayload, ({ roomId, targetSocketId }, callback) => {
    const room = getRoom(roomId);
    if (!canKickRoomMember(room, socket.id, targetSocketId)) {
      return reject(socket, 'kickUser', callback, 'Not authorized to kick this user.', 'FORBIDDEN');
    }
    kickMember(room, targetSocketId);
    respond(callback, { success: true, message: 'Kicked.' });
  });

  function registerVotingEvent(event, apply) {
    onEvent(socket, event, roundPayload, (payload, callback) => {
      const room = getRoom(payload.roomId);
      const result = apply(room, socket.id, payload);
      if (!result.success) return reject(socket, event, callback, result.message, result.code);
      if (result.changed) broadcastRoom(room);
      respond(callback, { success: true });
    });
  }

  registerVotingEvent('vote', castVote);
  registerVotingEvent('showVotes', revealVotes);
  registerVotingEvent('resetVotes', resetVotes);
}

module.exports = { registerRoomHandlers };
