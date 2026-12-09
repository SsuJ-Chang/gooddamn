const express = require('express');
const http = require('node:http');
const { createHash, timingSafeEqual } = require('node:crypto');
const { Server } = require('socket.io');
const { v4: uuidv4 } = require('uuid');
const { fibonacci } = require('./votingPatterns');
const {
  isRoomId, isUserId, isText, isPayload, optional, validRound,
  getClientAddress, RateLimiter,
} = require('./security');
require('dotenv').config();

const app = express();
const server = http.createServer(app);

const parsePositiveInt = (value, fallback) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};
const PORT = parsePositiveInt(process.env.PORT, 3001);
const MAX_ROOMS = 30;
const MAX_USERS = 10;
const MAX_CONNECTIONS = 500;
const MAX_CONNECTIONS_PER_IP = 50;
const ROOM_DURATION_MS = 2 * 60 * 60 * 1000;
const BAN_DURATION_MS = 60 * 1000;
const ADMIN_SESSION_MS = 30 * 60 * 1000;
const ADMIN_AUTH_MAX_ATTEMPTS = parsePositiveInt(process.env.ADMIN_AUTH_MAX_ATTEMPTS, 5);
const ADMIN_AUTH_COOLDOWN_MS = parsePositiveInt(process.env.ADMIN_AUTH_COOLDOWN_MS, 300000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const VOTING_VALUES = Object.freeze([...fibonacci]);

const allowedOrigins = (process.env.CLIENT_ORIGIN || '').split(',').map(origin => origin.trim())
  .filter(Boolean).map(origin => {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('CLIENT_ORIGIN must use http or https.');
    }
    return url.origin;
  });
if (process.env.NODE_ENV === 'production' && !allowedOrigins.length) {
  throw new Error('CLIENT_ORIGIN must be configured in production.');
}
if (process.argv.includes('--check-config')) {
  console.log('Server configuration valid.');
  process.exit(0);
}
// Same-origin polling requests and non-browser clients may not send Origin.
// Origin validation is not a substitute for authorization.
const isAllowedOrigin = origin => !origin || !allowedOrigins.length || allowedOrigins.includes(origin);

const handshakes = new RateLimiter();
const ipEvents = new RateLimiter();
const socketEvents = new RateLimiter(MAX_CONNECTIONS);
const roomCreations = new RateLimiter();
const rooms = new Map();
const roomBans = new Map();
const adminSessions = new Map();
const adminAuthFailures = new Map();
const activeByAddress = new Map();

app.disable('x-powered-by');
app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));

const io = new Server(server, {
  maxHttpBufferSize: 16 * 1024,
  cors: {
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) callback(null, true);
      else callback(new Error('Origin not allowed'));
    },
    methods: ['GET', 'POST'],
  },
  allowRequest: (req, callback) => {
    const address = getClientAddress(req, TRUST_PROXY);
    callback(null, isAllowedOrigin(req.headers.origin) &&
      io.engine.clientsCount < MAX_CONNECTIONS &&
      handshakes.allow(address, 80, 60000));
  },
});

const normalizeName = (value, fallback = 'Guest') => {
  const name = (value || '').trim().replace(/\p{Cc}/gu, '').trim();
  return name ? Array.from(name).slice(0, 20).join('') : fallback;
};

const respond = (callback, response) => {
  if (typeof callback === 'function') callback(response);
};

function reject(socket, event, callback, message, code = 'INVALID_REQUEST') {
  const response = { success: false, code, message };
  if (callback) respond(callback, response);
  else socket.emit(event.startsWith('admin') ? 'adminError' : 'roomError', response);
  return false;
}

// Validate untrusted arguments before touching room state. Each registered
// event shares the same error boundary.
function onEvent(socket, event, validator, handler) {
  socket.on(event, (...args) => {
    const callback = typeof args.at(-1) === 'function' ? args.pop() : null;
    // Older clients sent an explicit undefined callback, serialized as null.
    if (args.length === 2 && args[1] === null) args.pop();
    try {
      if (event === 'adminAuth') adminSessions.delete(socket.id);
      if (args.length > 1 || !validator(args[0])) {
        reject(socket, event, callback, 'Invalid request.');
        return;
      }
      handler(args[0], callback);
    } catch (error) {
      // Never log untrusted payloads (especially administrator credentials).
      console.error(`[Socket] ${event} failed: ${error.name}`);
      reject(socket, event, callback, 'Unable to complete request.', 'INTERNAL_ERROR');
    }
  });
}

const roomPayload = value => isPayload(value) && isRoomId(value.roomId);
const roundPayload = value => roomPayload(value) && validRound(value.roundId);
const emptyPayload = value => value === undefined || value === null;
const namePayload = value => isPayload(value) && isText(value.name) && Boolean(value.name.trim());
const createPayload = value => isPayload(value) &&
  optional(value.roomName, isText) && optional(value.userName, isText) &&
  optional(value.maxUsers, number => Number.isInteger(number) && number >= 1 && number <= MAX_USERS);
const joinPayload = value => roomPayload(value) && optional(value.userName, isText);
const kickPayload = value => roomPayload(value) && isUserId(value.targetSocketId);
const adminUserPayload = value => roomPayload(value) && isUserId(value.userId);

// Public room views never contain other members' secret votes before reveal.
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
  console.log(`[Room] Destroyed ${roomId}: ${reason}`);
}

function getRoom(roomId) {
  const room = rooms.get(roomId);
  if (room && room.expiresAt <= Date.now()) {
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
  room.users.set(socket.id, { name: socket.data.name, vote: null });
}

function removeMember(room, userId) {
  if (!room.users.delete(userId)) return;
  const member = io.sockets.sockets.get(userId);
  if (member) {
    if (member.data.roomId === room.id) member.data.roomId = null;
    member.leave(room.id);
  }
  if (!room.users.size) {
    destroyRoom(room.id, 'Room empty.');
    return;
  }
  if (room.owner === userId) room.owner = room.users.keys().next().value;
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

io.on('connection', socket => {
  socket.data.address = getClientAddress(socket.request, TRUST_PROXY);
  const address = socket.data.address;
  const count = activeByAddress.get(address) || 0;
  if (count >= MAX_CONNECTIONS_PER_IP || io.sockets.sockets.size > MAX_CONNECTIONS) {
    socket.disconnect(true);
    return;
  }
  activeByAddress.set(address, count + 1);
  socket.data.roomId = null;

  // Count every application packet, including unknown event names.
  socket.use(([event, ...args], next) => {
    if (!socketEvents.allow(socket.id, 100, 10000) ||
        !ipEvents.allow(address, 300, 10000)) {
      const callback = typeof args.at(-1) === 'function' ? args.at(-1) : null;
      reject(socket, typeof event === 'string' ? event : 'message', callback, 'Too many requests.', 'RATE_LIMITED');
      socket.disconnect(true);
      return;
    }
    next();
  });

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
    if (rooms.size >= MAX_ROOMS) return reject(socket, 'createRoom', callback, 'Room limit reached.', 'ROOM_LIMIT');
    const id = uuidv4();
    const name = normalizeName(roomName, 'New Room');
    const existing = new Set([...rooms.values()].map(room => room.name));
    let finalName = name;
    for (let suffix = 2; existing.has(finalName); suffix++) finalName = `${name} - ${suffix}`;
    const now = Date.now();
    const room = {
      id, name: finalName, owner: socket.id, maxUsers: maxUsers ?? MAX_USERS,
      users: new Map(), votesVisible: false, roundId: 1,
      createdAt: now, expiresAt: now + ROOM_DURATION_MS,
    };
    // Join the creator before publishing the room; failed creation cannot
    // consume an empty room slot.
    addMember(room, socket);
    rooms.set(id, room);
    broadcastRoom(room);
    respond(callback, { success: true, roomId: id });
  });

  onEvent(socket, 'joinRoom', joinPayload, ({ roomId, userName }, callback) => {
    if (socket.data.roomId) getRoom(socket.data.roomId);
    const room = getRoom(roomId);
    if (!room) return reject(socket, 'joinRoom', callback, 'Join failed.', 'ROOM_NOT_FOUND');
    if (room.users.has(socket.id)) {
      socket.emit('roomStateUpdated', roomView(room, socket.id));
      return respond(callback, { success: true, roomId });
    }
    if (socket.data.roomId) {
      return reject(socket, 'joinRoom', callback, 'Leave your current room first.', 'ALREADY_IN_ROOM');
    }
    if (!socket.data.name && userName?.trim()) socket.data.name = normalizeName(userName);
    if (!socket.data.name) return reject(socket, 'joinRoom', callback, 'Name is required.');
    if (room.users.size >= room.maxUsers) return reject(socket, 'joinRoom', callback, 'Room is full.', 'ROOM_FULL');
    if (isRoomBanned(roomId, socket.data.name, address)) {
      return reject(socket, 'joinRoom', callback, 'Access denied.', 'BANNED');
    }
    addMember(room, socket);
    broadcastRoom(room);
    respond(callback, { success: true, roomId });
  });

  onEvent(socket, 'leaveRoom', roomPayload, ({ roomId }, callback) => {
    const room = getRoom(roomId);
    if (!room?.users.has(socket.id)) return reject(socket, 'leaveRoom', callback, 'Not a room member.', 'FORBIDDEN');
    removeMember(room, socket.id);
    respond(callback, { success: true });
  });

  onEvent(socket, 'kickUser', kickPayload, ({ roomId, targetSocketId }, callback) => {
    const room = getRoom(roomId);
    if (!room || room.owner !== socket.id || targetSocketId === socket.id || !room.users.has(targetSocketId)) {
      return reject(socket, 'kickUser', callback, 'Not authorized to kick this user.', 'FORBIDDEN');
    }
    kickMember(room, targetSocketId);
    respond(callback, { success: true, message: 'Kicked.' });
  });

  onEvent(socket, 'vote', roundPayload, ({ roomId, roundId, vote }, callback) => {
    const room = getRoom(roomId);
    if (!room?.users.has(socket.id)) return reject(socket, 'vote', callback, 'Not a room member.', 'FORBIDDEN');
    if (vote !== null && !VOTING_VALUES.includes(vote)) return reject(socket, 'vote', callback, 'Invalid vote.');
    if (room.roundId !== roundId || room.votesVisible) {
      return reject(socket, 'vote', callback, 'This voting round is closed or has changed.', 'ROUND_CLOSED');
    }
    room.users.get(socket.id).vote = vote;
    broadcastRoom(room);
    respond(callback, { success: true });
  });

  onEvent(socket, 'showVotes', roundPayload, ({ roomId, roundId }, callback) => {
    const room = getRoom(roomId);
    if (!room || room.owner !== socket.id) return reject(socket, 'showVotes', callback, 'Room owner required.', 'FORBIDDEN');
    if (room.roundId !== roundId) return reject(socket, 'showVotes', callback, 'Voting round has changed.', 'ROUND_CLOSED');
    if (!room.votesVisible) {
      room.votesVisible = true;
      broadcastRoom(room);
    }
    respond(callback, { success: true });
  });

  onEvent(socket, 'resetVotes', roundPayload, ({ roomId, roundId }, callback) => {
    const room = getRoom(roomId);
    if (!room || room.owner !== socket.id) return reject(socket, 'resetVotes', callback, 'Room owner required.', 'FORBIDDEN');
    if (room.roundId !== roundId) return reject(socket, 'resetVotes', callback, 'Voting round has changed.', 'ROUND_CLOSED');
    room.votesVisible = false;
    room.roundId++;
    for (const user of room.users.values()) user.vote = null;
    broadcastRoom(room);
    respond(callback, { success: true });
  });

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

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.roomId);
    if (room) removeMember(room, socket.id);
    adminSessions.delete(socket.id);
    socketEvents.delete(socket.id);
    const remaining = (activeByAddress.get(address) || 1) - 1;
    if (remaining) activeByAddress.set(address, remaining);
    else activeByAddress.delete(address);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const id of rooms.keys()) getRoom(id);
  for (const id of roomBans.keys()) cleanupRoomBans(id, now);
  for (const [address, entry] of adminAuthFailures) {
    if (entry.expiresAt <= now) adminAuthFailures.delete(address);
  }
  for (const [id, expiresAt] of adminSessions) {
    if (expiresAt <= now) adminSessions.delete(id);
  }
  for (const limiter of [handshakes, ipEvents, socketEvents, roomCreations]) limiter.cleanup(now);
}, 60000).unref();

server.listen(PORT, () => {
  console.log(`SERVER RUNNING ON PORT ${PORT}`);
});
