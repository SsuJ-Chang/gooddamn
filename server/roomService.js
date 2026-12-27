const { logger } = require('./logger');
const { BAN_DURATION_MS, isRoomExpired, addRoomMember, removeRoomMember, roomView } = require('./domain/roomRules');

function createRoomService(io) {
  const rooms = new Map();
  const roomBans = new Map();

  function broadcastRoom(room) {
    for (const id of room.users.keys()) {
      io.sockets.sockets.get(id)?.emit('roomStateUpdated', roomView(room, id));
    }
  }

  function destroyRoom(roomId, reason = 'Room closed.') {
    const room = rooms.get(roomId);
    if (!room) return;
    rooms.delete(roomId);
    roomBans.delete(roomId);
    for (const id of room.users.keys()) {
      const member = io.sockets.sockets.get(id);
      if (member) {
        if (member.data.roomId === roomId) member.data.roomId = null;
        member.leave(roomId);
        member.emit('roomExpired', { roomId, message: reason });
      }
    }
    const categories = {
      'Room expired.': 'room_expired',
      'Room empty.': 'room_empty',
      'God closed room.': 'room_admin_closed',
      'Server reset.': 'room_reset',
    };
    logger.record(categories[reason] || 'room_closed');
  }

  function getRoom(roomId, now = Date.now()) {
    const room = rooms.get(roomId);
    if (room && isRoomExpired(room, now)) {
      destroyRoom(roomId, 'Room expired.');
      return undefined;
    }
    return room;
  }

  function cleanupRoomBans(roomId, now = Date.now()) {
    const bans = roomBans.get(roomId);
    if (!bans) return;
    for (const [key, expiresAt] of bans) {
      if (expiresAt <= now) bans.delete(key);
    }
    if (!bans.size) roomBans.delete(roomId);
  }

  // Reclaim expired rooms before capacity checks or admin snapshots, not only on the timer.
  function cleanupExpiredRooms(now = Date.now()) {
    for (const id of rooms.keys()) getRoom(id, now);
  }

  function cleanup(now = Date.now()) {
    cleanupExpiredRooms(now);
    for (const id of roomBans.keys()) cleanupRoomBans(id, now);
  }

  function disconnectMember(socket) {
    const roomId = socket.data.roomId;
    socket.data.roomId = null;
    const room = getRoom(roomId);
    if (room) removeMember(room, socket.id);
  }

  function addRoomBan(roomId, name, address) {
    cleanupRoomBans(roomId);
    const bans = roomBans.get(roomId) || new Map();
    const expiresAt = Date.now() + BAN_DURATION_MS;
    if (name) bans.set(`name:${name}`, expiresAt);
    if (address && address !== 'unknown') bans.set(`addr:${address}`, expiresAt);
    roomBans.set(roomId, bans);
  }

  function isRoomBanned(roomId, name, address) {
    cleanupRoomBans(roomId);
    const bans = roomBans.get(roomId);
    return Boolean(bans?.has(`name:${name}`) || bans?.has(`addr:${address}`));
  }

  function addMember(room, socket) {
    socket.join(room.id);
    socket.data.roomId = room.id;
    addRoomMember(room, socket.id, socket.data.name);
  }

  function removeMember(room, userId) {
    if (!removeRoomMember(room, userId)) return;
    const member = io.sockets.sockets.get(userId);
    if (member) {
      if (member.data.roomId === room.id) member.data.roomId = null;
      member.leave(room.id);
    }
    if (!room.users.size) {
      destroyRoom(room.id, 'Room empty.');
      return;
    }
    broadcastRoom(room);
  }

  function kickMember(room, userId) {
    const user = room.users.get(userId);
    if (!user) return false;
    const target = io.sockets.sockets.get(userId);
    addRoomBan(room.id, user.name, target?.data.address);
    removeMember(room, userId);
    if (target) {
      target.emit('kicked', { roomId: room.id });
      target.disconnect(true);
    }
    return true;
  }

  return { rooms, roomView, broadcastRoom, destroyRoom, getRoom, cleanupExpiredRooms, cleanup, disconnectMember, isRoomBanned, addMember, removeMember, kickMember };
}

module.exports = { createRoomService };
