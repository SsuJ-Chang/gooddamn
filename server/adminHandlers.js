const { logger } = require('./logger');
const { ADMIN_SESSION_MS, ADMIN_AUTH_MAX_ATTEMPTS, ADMIN_AUTH_COOLDOWN_MS } = require('./config');
const { isPayload, isText } = require('./security');
const { respond, reject, emptyPayload, roomPayload, adminUserPayload } = require('./socketProtocol');

function registerAdminHandlers(socket, onEvent, roomService, adminService) {
  const { rooms, getRoom, destroyRoom, kickMember } = roomService;
  const { adminSessions, adminAuthFailures, getAdminAuthFailure, passwordMatches, requireAdmin, adminView, broadcastAdminData } = adminService;
  const { address } = socket.data;

  onEvent(socket, 'adminAuth', value => isPayload(value) && isText(value.password, 1024), ({ password }, callback) => {
    const now = Date.now();
    const failure = getAdminAuthFailure(address, now);
    let result;
    if (failure.lockedUntil > now) {
      result = { success: false, locked: true, attempts: failure.attempts, retryAfterMs: failure.lockedUntil - now };
    } else if (passwordMatches(password)) {
      adminAuthFailures.delete(address);
      adminSessions.set(socket.id, now + ADMIN_SESSION_MS);
      result = { success: true };
    } else if (!adminAuthFailures.has(address) && adminAuthFailures.size >= 5000) {
      result = { success: false, locked: true, message: 'Too many authentication attempts. Try again later.' };
    } else {
      const attempts = failure.attempts + 1;
      const lockedUntil = attempts >= ADMIN_AUTH_MAX_ATTEMPTS ? now + ADMIN_AUTH_COOLDOWN_MS : 0;
      adminAuthFailures.set(address, { attempts, lockedUntil, expiresAt: now + ADMIN_AUTH_COOLDOWN_MS });
      result = { success: false, attempts, locked: Boolean(lockedUntil), retryAfterMs: lockedUntil ? ADMIN_AUTH_COOLDOWN_MS : 0 };
    }
    logger.record(result.success ? 'admin_auth_success' :
      result.locked ? 'admin_auth_locked' : 'admin_auth_failure');
    result.maxAttempts = ADMIN_AUTH_MAX_ATTEMPTS;
    socket.emit('adminAuthResult', result);
    respond(callback, result);
  });

  onEvent(socket, 'adminLogout', emptyPayload, (_payload, callback) => {
    adminSessions.delete(socket.id);
    respond(callback, { success: true });
  });

  onEvent(socket, 'adminGetData', emptyPayload, (_payload, callback) => {
    if (!requireAdmin(socket, 'adminGetData', callback)) return;
    socket.emit('adminDataUpdated', adminView());
    respond(callback, { success: true });
  });

  onEvent(socket, 'adminDeleteRoom', roomPayload, ({ roomId }, callback) => {
    if (!requireAdmin(socket, 'adminDeleteRoom', callback)) return;
    if (!getRoom(roomId)) return reject(socket, 'adminDeleteRoom', callback, 'Room not found.', 'ROOM_NOT_FOUND');
    destroyRoom(roomId, 'God closed room.');
    broadcastAdminData();
    respond(callback, { success: true });
  });

  onEvent(socket, 'adminDeleteUser', adminUserPayload, ({ roomId, userId }, callback) => {
    if (!requireAdmin(socket, 'adminDeleteUser', callback)) return;
    const room = getRoom(roomId);
    if (!room || !kickMember(room, userId)) return reject(socket, 'adminDeleteUser', callback, 'User not found.', 'USER_NOT_FOUND');
    broadcastAdminData();
    respond(callback, { success: true });
  });

  onEvent(socket, 'adminNuke', emptyPayload, (_payload, callback) => {
    if (!requireAdmin(socket, 'adminNuke', callback)) return;
    for (const id of rooms.keys()) destroyRoom(id, 'Server reset.');
    broadcastAdminData();
    respond(callback, { success: true });
  });
}

module.exports = { registerAdminHandlers };
