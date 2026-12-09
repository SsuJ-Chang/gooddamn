const { createHash, timingSafeEqual } = require('node:crypto');
const { ADMIN_PASSWORD } = require('./config');
const { reject } = require('./socketProtocol');

function createAdminService(io, roomService) {
  const { rooms, cleanupExpiredRooms } = roomService;
  const adminSessions = new Map();
  const adminAuthFailures = new Map();

  function isAdmin(socket) {
    const expiresAt = adminSessions.get(socket.id);
    if (!expiresAt || expiresAt <= Date.now()) {
      adminSessions.delete(socket.id);
      return false;
    }
    return true;
  }

  // Admin data contains only what the admin interface actually needs.
  // Never broadcast this collection to anonymous connections.
  function adminView() {
    cleanupExpiredRooms();
    return Object.fromEntries([...rooms].map(([id, room]) => [id, {
      id, name: room.name, owner: room.owner, createdAt: room.createdAt,
      expiresAt: room.expiresAt, maxUsers: room.maxUsers,
      users: Object.fromEntries([...room.users].map(([userId, user]) => [userId, {
        id: userId, name: user.name,
      }])),
    }]));
  }

  function broadcastAdminData() {
    const snapshot = adminView();
    for (const id of adminSessions.keys()) {
      const socket = io.sockets.sockets.get(id);
      if (socket && isAdmin(socket)) socket.emit('adminDataUpdated', snapshot);
      else adminSessions.delete(id);
    }
  }

  function requireAdmin(socket, event, callback) {
    return isAdmin(socket) || reject(socket, event, callback, 'Administrator authentication required.', 'UNAUTHORIZED');
  }

  function getAdminAuthFailure(address, now = Date.now()) {
    const entry = adminAuthFailures.get(address);
    if (entry && entry.expiresAt > now) return entry;
    adminAuthFailures.delete(address);
    return { attempts: 0, lockedUntil: 0 };
  }

  function passwordMatches(password) {
    if (!ADMIN_PASSWORD || !password) return false;
    const digest = value => createHash('sha256').update(value).digest();
    return timingSafeEqual(digest(password), digest(ADMIN_PASSWORD));
  }

  function cleanup(now = Date.now()) {
    for (const [address, entry] of adminAuthFailures) {
      if (entry.expiresAt <= now) adminAuthFailures.delete(address);
    }
    for (const [id, expiresAt] of adminSessions) {
      if (expiresAt <= now) adminSessions.delete(id);
    }
  }

  return { cleanup, adminSessions, adminAuthFailures, adminView, broadcastAdminData, requireAdmin, getAdminAuthFailure, passwordMatches };
}

module.exports = { createAdminService };
