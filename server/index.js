const express = require('express');
const http = require('node:http');
const { Server } = require('socket.io');
const { getClientAddress, RateLimiter } = require('./security');
const { PORT, MAX_CONNECTIONS, MAX_CONNECTIONS_PER_IP, TRUST_PROXY, isAllowedOrigin } = require('./config');
const { reject } = require('./socketProtocol');
const { createEventHandler } = require('./eventHandler');
const { createRoomService } = require('./roomService');
const { createAdminService } = require('./adminService');
const { registerRoomHandlers } = require('./roomHandlers');
const { registerAdminHandlers } = require('./adminHandlers');

if (process.argv.includes('--check-config')) {
  console.log('Server configuration valid.');
  process.exit(0);
}

const app = express();
const server = http.createServer(app);

const handshakes = new RateLimiter();
const ipEvents = new RateLimiter();
const socketEvents = new RateLimiter(MAX_CONNECTIONS);
const roomCreations = new RateLimiter();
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

const roomService = createRoomService(io);
const { rooms, roomBans, getRoom, cleanupRoomBans, removeMember } = roomService;
const adminService = createAdminService(io, rooms);
const { adminSessions, adminAuthFailures } = adminService;
const onEvent = createEventHandler(adminSessions);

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

  registerRoomHandlers(socket, onEvent, roomService, roomCreations);
  registerAdminHandlers(socket, onEvent, roomService, adminService);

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
