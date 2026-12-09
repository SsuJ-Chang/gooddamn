const assert = require('node:assert/strict');
const { test } = require('node:test');
process.env.CLIENT_ORIGIN = 'https://gooddamn.test';

function testRoomLifecycle() {
  const { createRoomService } = require('../../server/roomService');
  const { createAdminService } = require('../../server/adminService');
  const { registerRoomHandlers } = require('../../server/roomHandlers');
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
}

test('room expiry, member lifecycle and capacity reclamation', testRoomLifecycle);
