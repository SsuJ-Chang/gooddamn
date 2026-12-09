const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { io } = require('socket.io-client');
const { getClientAddress, RateLimiter } = require('../server/security');

const PORT = 3101;
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const ALLOWED_ORIGIN = 'https://gooddamn.test';
const BLOCKED_ORIGIN = 'https://blocked.test';
const EXPECTED_VOTES = ['1', '2', '3', '5', '8', '13', '20', '?'];
const sockets = new Set();
let serverProcess;

function waitForServer() {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server did not start in time')), 10000);
    serverProcess.stdout.on('data', chunk => {
      const output = chunk.toString();
      process.stdout.write(output);
      if (output.includes(`SERVER RUNNING ON PORT ${PORT}`)) {
        clearTimeout(timeout);
        resolve();
      }
    });
    serverProcess.stderr.on('data', chunk => process.stderr.write(chunk.toString()));
    serverProcess.once('exit', code => {
      clearTimeout(timeout);
      reject(new Error(`Server exited with code ${code}`));
    });
  });
}

function connectSocket({ origin = ALLOWED_ORIGIN, transports = ['websocket'], forwarded } = {}) {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, {
      transports, timeout: 3000, reconnection: false, forceNew: true,
      extraHeaders: { Origin: origin, ...(forwarded ? { 'X-Forwarded-For': forwarded } : {}) },
    });
    sockets.add(socket);
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error('Timed out connecting'));
    }, 5000);
    socket.once('connect', () => { clearTimeout(timeout); resolve(socket); });
    socket.once('connect_error', error => {
      clearTimeout(timeout);
      socket.close();
      reject(error);
    });
  });
}

function waitEvent(socket, event, predicate = () => true, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, handle);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeoutMs);
    function handle(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timeout);
      socket.off(event, handle);
      resolve(payload);
    }
    socket.on(event, handle);
  });
}

const request = (socket, event, payload) => socket.timeout(3000).emitWithAck(event, payload);
async function ok(socket, event, payload) {
  const result = await request(socket, event, payload);
  assert.equal(result.success, true, `${event}: ${JSON.stringify(result)}`);
  return result;
}
async function denied(socket, event, payload, code) {
  const result = await request(socket, event, payload);
  assert.equal(result.success, false, `${event} unexpectedly succeeded`);
  assert.equal(result.code, code, `${event}: ${JSON.stringify(result)}`);
  return result;
}

async function createRoom(socket, name, maxUsers = 10) {
  const update = waitEvent(socket, 'roomStateUpdated');
  const result = await ok(socket, 'createRoom', { roomName: name, userName: name, maxUsers });
  const room = await update;
  assert.equal(room.id, result.roomId);
  return room;
}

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
  console.log('ok - trusted proxy and bounded rate limiter');
}

async function testOrigin() {
  for (const transports of [['polling'], ['websocket']]) {
    const allowed = await connectSocket({ transports });
    allowed.close();
    await assert.rejects(connectSocket({ origin: BLOCKED_ORIGIN, transports }));
  }
  console.log('ok - blocked origins rejected for polling and WebSocket');
}

async function testAuthorizationAndRoomFlow() {
  const host = await connectSocket();
  const member = await connectSocket();
  const outsider = await connectSocket();
  const admin = await connectSocket();
  const guest = await connectSocket();
  const adminLeaks = [];
  for (const s of [host, member, outsider, guest]) s.on('adminDataUpdated', data => adminLeaks.push(data));

  // A failed registration or room creation must not create empty rooms.
  await denied(guest, 'createRoom', { roomName: 'No name' }, 'INVALID_REQUEST');
  await denied(guest, 'createRoom', { userName: 'Oversized', maxUsers: 5000 }, 'INVALID_REQUEST');
  await denied(guest, 'createRoom', { userName: 'Negative', maxUsers: -1 }, 'INVALID_REQUEST');

  const room = await createRoom(host, 'Host', 2);
  const other = await createRoom(outsider, 'Other');
  const roomId = room.id;
  const roundId = room.roundId;
  assert.deepEqual(room.votingValues, EXPECTED_VOTES);
  assert.equal(roundId, 1);
  assert.ok(room.expiresAt - Date.now() > 7100000 && room.expiresAt - Date.now() <= 7200000);
  assert.equal(room.maxUsers, 2);
  await ok(member, 'joinRoom', { roomId, userName: 'Member' });
  await denied(guest, 'joinRoom', { roomId, userName: 'Guest' }, 'ROOM_FULL');
  await denied(host, 'createRoom', { roomName: 'Duplicate' }, 'ALREADY_IN_ROOM');
  await denied(host, 'joinRoom', { roomId: other.id }, 'ALREADY_IN_ROOM');
  await denied(outsider, 'vote', { roomId, roundId, vote: '8' }, 'FORBIDDEN');
  await denied(member, 'showVotes', { roomId, roundId }, 'FORBIDDEN');
  await denied(member, 'resetVotes', { roomId, roundId }, 'FORBIDDEN');

  const hostView = waitEvent(host, 'roomStateUpdated', r => r.users[host.id].hasVoted);
  const memberView = waitEvent(member, 'roomStateUpdated', r => r.users[host.id].hasVoted);
  await ok(host, 'vote', { roomId, roundId, vote: '3' });
  assert.equal((await hostView).users[host.id].vote, '3');
  const masked = await memberView;
  assert.equal(masked.votesVisible, false);
  assert.equal(masked.users[host.id].vote, null);
  assert.equal(masked.users[host.id].hasVoted, true);
  await denied(host, 'vote', { roomId, roundId, vote: '999' }, 'INVALID_REQUEST');
  await ok(member, 'vote', { roomId, roundId, vote: '?' });
  const duplicate = waitEvent(member, 'roomStateUpdated', r => r.users[member.id].vote === '?');
  await ok(member, 'joinRoom', { roomId });
  assert.equal((await duplicate).users[member.id].vote, '?');

  await denied(host, 'kickUser', { roomId, targetSocketId: outsider.id }, 'FORBIDDEN');
  assert.equal(outsider.connected, true);
  const revealed = waitEvent(member, 'roomStateUpdated', r => r.votesVisible);
  await ok(host, 'showVotes', { roomId, roundId });
  assert.equal((await revealed).users[host.id].vote, '3');
  await denied(member, 'vote', { roomId, roundId, vote: '13' }, 'ROUND_CLOSED');
  const reset = waitEvent(member, 'roomStateUpdated', r => r.roundId === roundId + 1);
  await ok(host, 'resetVotes', { roomId, roundId });
  assert.equal((await reset).users[member.id].hasVoted, false);
  await denied(host, 'vote', { roomId, roundId, vote: '8' }, 'ROUND_CLOSED');
  await ok(host, 'vote', { roomId, roundId: roundId + 1, vote: '8' });
  console.log('ok - capacity, room isolation, secret votes, owner permissions, round locking, idempotent join');

  // Anonymous clients cannot acquire administrative data or invoke actions.
  await denied(guest, 'adminGetData', undefined, 'UNAUTHORIZED');
  await denied(guest, 'adminDeleteRoom', { roomId: other.id }, 'UNAUTHORIZED');
  await denied(guest, 'adminDeleteUser', { roomId, userId: member.id }, 'UNAUTHORIZED');
  await denied(guest, 'adminNuke', undefined, 'UNAUTHORIZED');
  await ok(admin, 'adminAuth', { password: 'secret' });
  const dataEvent = waitEvent(admin, 'adminDataUpdated');
  await ok(admin, 'adminGetData');
  const adminData = await dataEvent;
  assert.equal(Object.keys(adminData).length, 2);
  assert.equal('vote' in adminData[roomId].users[host.id], false);
  const adminUpdated = waitEvent(admin, 'adminDataUpdated', data => !data[other.id]);
  await ok(admin, 'adminDeleteRoom', { roomId: other.id });
  await adminUpdated;
  const kicked = waitEvent(member, 'kicked');
  const adminUserUpdate = waitEvent(admin, 'adminDataUpdated', data => !data[roomId].users[member.id]);
  await ok(admin, 'adminDeleteUser', { roomId, userId: member.id });
  await kicked;
  await adminUserUpdate;
  const banned = await connectSocket({ forwarded: '198.51.100.60' });
  await denied(banned, 'joinRoom', { roomId, userName: 'Different name' }, 'BANNED');
  const emptied = waitEvent(admin, 'adminDataUpdated', data => !Object.keys(data).length);
  await ok(admin, 'adminNuke');
  await emptied;
  const failedReauth = await request(admin, 'adminAuth', { password: 'wrong' });
  assert.equal(failedReauth.success, false);
  await denied(admin, 'adminGetData', undefined, 'UNAUTHORIZED');
  await ok(admin, 'adminAuth', { password: 'secret' });
  await ok(admin, 'adminLogout');
  await denied(admin, 'adminGetData', undefined, 'UNAUTHORIZED');
  // Initial request on each client after the broadcasts acts as a delivery barrier.
  for (const s of [host, outsider, guest]) await ok(s, 'checkRoom', { roomId });
  assert.equal(adminLeaks.length, 0);
  console.log('ok - admin isolation, minimal data, logout, ban and cross-room protection');

  // Invalid arguments must be rejected without crashing the server.
  for (const event of ['register', 'checkRoom', 'createRoom', 'joinRoom', 'leaveRoom', 'kickUser',
    'vote', 'showVotes', 'resetVotes', 'adminAuth', 'adminDeleteRoom', 'adminDeleteUser']) {
    await denied(guest, event, null, 'INVALID_REQUEST');
  }
  for (const event of ['adminGetData', 'adminLogout', 'adminNuke']) {
    await denied(guest, event, { unexpected: true }, 'INVALID_REQUEST');
  }
  for (const roomId of ['constructor', '__proto__', 'toString', [], {}]) {
    await denied(guest, 'joinRoom', { roomId }, 'INVALID_REQUEST');
  }
  assert.equal((await fetch(`${SERVER_URL}/health`)).status, 200);
  console.log('ok - malformed events and inherited object keys do not crash server');

  // Two rooms were already created from this IP; three more are allowed.
  const departing = await connectSocket();
  const transferable = await createRoom(departing, 'Disconnect owner');
  await ok(guest, 'joinRoom', { roomId: transferable.id });
  const transferred = waitEvent(guest, 'roomStateUpdated', r => r.owner === guest.id);
  departing.close();
  assert.equal(Object.keys((await transferred).users).length, 1);
  await ok(guest, 'leaveRoom', { roomId: transferable.id });
  assert.equal((await ok(guest, 'checkRoom', { roomId: transferable.id })).exists, false);
  console.log('ok - real socket disconnect transfers ownership and empty room is reclaimed');
  for (let i = 0; i < 2; i++) {
    const created = await createRoom(guest, `Rate limit ${i}`);
    await ok(guest, 'leaveRoom', { roomId: created.id });
  }
  await denied(guest, 'createRoom', { roomName: 'Too many' }, 'RATE_LIMITED');
  console.log('ok - room creation quota');
}

async function testAdminRateLimit() {
  const a = await connectSocket({ forwarded: '198.51.100.1' });
  const b = await connectSocket({ forwarded: '198.51.100.2' });
  const first = await request(a, 'adminAuth', { password: 'wrong-1' });
  assert.equal(first.attempts, 1);
  assert.equal(first.locked, false);
  const second = await request(b, 'adminAuth', { password: 'wrong-2' });
  assert.equal(second.attempts, 2);
  assert.equal(second.locked, true);
  const correct = await request(a, 'adminAuth', { password: 'secret' });
  assert.equal(correct.success, false);
  assert.equal(correct.locked, true);
  console.log('ok - forged X-Forwarded-For cannot bypass lockout');
}

async function testEventRateLimit() {
  const socket = await connectSocket();
  const disconnected = waitEvent(socket, 'disconnect');
  for (let i = 0; i < 105; i++) socket.emit('unrecognizedEvent');
  await disconnected;
  assert.equal(socket.connected, false);
  assert.equal((await fetch(`${SERVER_URL}/health`)).status, 200);
  console.log('ok - unknown event flood is rate limited without stopping server');
}

function testRoomLifecycle() {
  const { createRoomService } = require('../server/roomService');
  const { createAdminService } = require('../server/adminService');
  const { registerRoomHandlers } = require('../server/roomHandlers');
  const members = new Map();
  const service = createRoomService({ sockets: { sockets: members } });
  const admin = createAdminService({ sockets: { sockets: members } }, service);
  const now = Date.now();
  function member(id) {
    const socket = {
      id, data: { name: id, address: '127.0.0.1', roomId: null },
      events: [], joined: new Set(),
      join(roomId) { this.joined.add(roomId); },
      leave(roomId) { this.joined.delete(roomId); },
      emit(event, payload) { this.events.push([event, payload]); },
      disconnect() { members.delete(id); },
    };
    members.set(id, socket);
    return socket;
  }
  function room(id, expiresAt, owner) {
    const value = { id, name: id, owner: owner.id, maxUsers: 10, users: new Map(),
      votesVisible: false, roundId: 1, createdAt: now, expiresAt };
    service.rooms.set(id, value);
    service.addMember(value, owner);
    return value;
  }
  const host = member('host');
  const guest = member('guest');
  const live = room('live', now + 60000, host);
  service.addMember(live, guest);
  service.disconnectMember(host);
  service.disconnectMember(host);
  assert.equal(live.owner, guest.id);
  assert.equal(live.users.size, 1);
  assert.equal(host.data.roomId, null);
  assert.equal(host.joined.size, 0);
  service.disconnectMember(guest);
  assert.equal(service.rooms.size, 0);

  const expired = room('expired', now - 1, host);
  service.addMember(expired, guest);
  service.cleanup(now);
  assert.equal(service.rooms.size, 0);
  for (const socket of [host, guest]) {
    assert.equal(socket.data.roomId, null);
    assert.equal(socket.joined.size, 0);
    assert.equal(socket.events.filter(([event]) => event === 'roomExpired').length, 1);
  }
  service.cleanup(now);
  assert.equal(host.events.filter(([event]) => event === 'roomExpired').length, 1);

  // An admin read must not expose stale rooms between scheduled cleanup runs.
  room('stale-admin', now - 1, host);
  assert.deepEqual(admin.adminView(), {});
  assert.equal(host.data.roomId, null);

  // Expired rooms must not block new rooms or reserve a room name.
  for (let i = 0; i < 30; i++) room('stale-' + i, now - 1, member('old-' + i));
  const creator = member('creator');
  const handlers = new Map();
  registerRoomHandlers(creator, (_socket, event, _validator, handler) => {
    handlers.set(event, handler);
  }, service, { allow: () => true });
  let result;
  handlers.get('createRoom')({ roomName: 'stale-0' }, value => { result = value; });
  assert.equal(result.success, true);
  assert.equal(service.rooms.size, 1);
  assert.equal(service.rooms.get(result.roomId).name, 'stale-0');
  admin.adminSessions.set(creator.id, now);
  admin.adminAuthFailures.set('expired', { expiresAt: now });
  admin.cleanup(now);
  assert.equal(admin.adminSessions.size, 0);
  assert.equal(admin.adminAuthFailures.size, 0);
  console.log('ok - room lifecycle, owner transfer, duplicate disconnect, expiry and capacity reclamation');
}

async function testErrorHandlingAndLogs() {
  const { createLogger } = require('../server/logger');
  const { createEventHandler } = require('../server/eventHandler');
  const lines = [];
  const log = createLogger({ log: line => lines.push(line), error: line => lines.push(line) });
  const secret = 'do-not-log-this-secret';
  const handlers = new Map();
  const socket = { id: 'socket-secret', on: (event, handler) => handlers.set(event, handler),
    emit: () => { throw new Error('Unexpected emit'); } };
  const sessions = new Map([[socket.id, Date.now() + 1000]]);
  const onEvent = createEventHandler(sessions, log);
  onEvent(socket, 'adminAuth', () => true, () => { throw new Error(secret); });
  onEvent(socket, 'vote', () => true, async () => { throw new Error(secret); });
  for (const event of ['adminAuth', 'vote']) {
    const response = await new Promise(resolve => handlers.get(event)({ password: secret }, resolve));
    assert.deepEqual(response, { success: false, code: 'INTERNAL_ERROR', message: 'Unable to complete request.' });
  }
  assert.equal(sessions.size, 0);

  let acknowledgments = 0;
  onEvent(socket, 'vote', () => true, async (_value, ack) => {
    ack({ success: true });
    throw new Error(secret);
  });
  handlers.get('vote')({}, () => acknowledgments++);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(acknowledgments, 1);

  log.record(secret);
  for (let i = 0; i < 1000; i++) log.record('rate_limited');
  log.eventError(secret);
  log.flush();
  log.flush();
  const records = lines.map(JSON.parse);
  assert.equal(records.filter(r => r.event === 'activity_summary').length, 1);
  const summary = records.find(r => r.event === 'activity_summary');
  assert.equal(summary.counts.rate_limited, 1000);
  assert.equal(summary.counts.socket_event_error, 4);
  assert.equal(records.filter(r => r.event === 'socket_event_error').length, 3);
  assert.ok(!lines.join(' ').includes(secret));
  assert.ok(!lines.join(' ').includes(socket.id));
  console.log('ok - synchronous/asynchronous error boundary, single acknowledgment and bounded redacted logs');
}

async function main() {
  testSecurityHelpers();
  testRoomLifecycle();
  await testErrorHandlingAndLogs();
  serverProcess = spawn(process.execPath, ['index.js'], {
    cwd: 'server',
    env: {
      ...process.env, PORT: String(PORT), NODE_ENV: 'production',
      ADMIN_PASSWORD: 'secret', ADMIN_AUTH_MAX_ATTEMPTS: '2',
      ADMIN_AUTH_COOLDOWN_MS: '60000', CLIENT_ORIGIN: ALLOWED_ORIGIN, TRUST_PROXY: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForServer();
  await testOrigin();
  await testAuthorizationAndRoomFlow();
  await testAdminRateLimit();
  await testEventRateLimit();
  console.log('smoke test passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  for (const socket of sockets) socket.close();
  if (serverProcess) serverProcess.kill();
});
