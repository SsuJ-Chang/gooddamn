const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { setTimeout: pause } = require('node:timers/promises');
const { createTestHarness } = require('wrangler');

const TEST_PASSWORD = 'local-admin-fixture';

function receive(socket, accepts) {
  const timeout = AbortSignal.timeout(5000);
  return new Promise((resolve, reject) => {
    timeout.addEventListener('abort', () => reject(new Error('No matching room event')), { once: true });
    function listener(event) {
      const message = JSON.parse(event.data);
      if (!accepts(message)) return;
      socket.removeEventListener('message', listener);
      resolve(message.payload);
    }
    socket.addEventListener('message', listener, { signal: timeout });
  });
}

function command(socket, type, payload) {
  const requestId = randomUUID();
  const response = receive(socket, message => message.type === 'ack' && message.requestId === requestId);
  socket.send(JSON.stringify({ version: 1, type, requestId, payload }));
  return response;
}

test('Workers administrator sessions authorize management and keep ballots out of the admin view', { timeout: 30000 }, async t => {
  const server = createTestHarness({ workers: [{ configPath: './wrangler.jsonc', secrets: { ADMIN_PASSWORD: TEST_PASSWORD } }] });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.close();
    await server.close();
  });
  const { url } = await server.listen();
  const adminRooms = '/api/admin/rooms';
  const adminSession = '/api/admin/session';

  async function request(path, { method = 'GET', body, cookie, origin = url.origin, address = '192.0.2.10' } = {}) {
    const headers = { Origin: origin, 'CF-Connecting-IP': address };
    if (cookie) headers.Cookie = cookie;
    if (body) headers['Content-Type'] = 'application/json';
    return fetch(new URL(path, url), { method, headers, body: body && JSON.stringify(body) });
  }

  async function connect(roomId, token) {
    const endpoint = new URL(`/ws/${roomId}`, url);
    endpoint.protocol = 'ws:';
    const socket = new WebSocket(endpoint, { headers: { Origin: url.origin, 'CF-Connecting-IP': '192.0.2.20' } });
    sockets.push(socket);
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
    const identity = await command(socket, 'resume', { token });
    assert.equal(identity.success, true);
    return { socket, memberId: identity.memberId };
  }

  async function createRoom(roomName) {
    const response = await request('/api/rooms', { method: 'POST', body: { roomName, userName: 'Host', operationId: randomUUID() } });
    assert.equal(response.status, 200);
    return response.json();
  }

  const first = await createRoom('First');
  const host = await connect(first.roomId, first.token);
  const admission = await request(`/api/rooms/${first.roomId}/members`, {
    method: 'POST', body: { userName: 'Guest', operationId: randomUUID() }, address: '192.0.2.20',
  });
  const guest = await connect(first.roomId, (await admission.json()).token);
  assert.equal((await command(guest.socket, 'vote', { roomId: first.roomId, roundId: 1, vote: '5' })).success, true);
  assert.equal((await command(host.socket, 'showVotes', { roomId: first.roomId, roundId: 1 })).success, true);

  assert.equal((await request(adminRooms)).status, 401);
  assert.equal((await request(`${adminRooms}/${first.roomId}`, { method: 'DELETE' })).status, 401);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const response = await request(adminSession, { method: 'POST', body: { password: 'wrong-test-value' } });
    assert.equal(response.status, attempt === 5 ? 429 : 401);
    assert.equal((await response.json()).attempts, attempt);
  }
  assert.equal((await request(adminSession, { method: 'POST', body: { password: TEST_PASSWORD } })).status, 429);
  const login = await request(adminSession, { method: 'POST', body: { password: TEST_PASSWORD }, address: '192.0.2.11' });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { success: true, maxAttempts: 5 });
  const setCookie = login.headers.get('Set-Cookie');
  assert.match(setCookie, /^__Host-gooddamn-admin=.*; Path=\/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict$/);
  const cookie = setCookie.split(';')[0];
  const crossOrigin = await request(`${adminRooms}/${first.roomId}`, { method: 'DELETE', cookie, origin: 'https://elsewhere.example' });
  assert.equal(crossOrigin.status, 403);
  const listed = await request(adminRooms, { cookie });
  assert.equal(listed.headers.get('Cache-Control'), 'no-store');
  const { adminData } = await listed.json();
  assert.deepEqual(adminData[first.roomId].users[guest.memberId], { id: guest.memberId, name: 'Guest' });
  assert.equal(adminData[first.roomId].owner, host.memberId);

  const env = await server.getWorker().getEnv();
  const registry = env.ROOM_REGISTRY.getByName('rooms');
  const socketAddress = '192.0.2.20';
  const leases = await Promise.all(Array.from({ length: 48 }, () => registry.reserveSocket(first.roomId, socketAddress)));
  assert.ok(leases.every(lease => lease.success));
  assert.equal((await registry.reserveSocket(first.roomId, socketAddress)).code, 'RATE_LIMITED');

  const kicked = receive(guest.socket, message => message.type === 'kicked');
  const guestClosed = once(guest.socket, 'close', { signal: AbortSignal.timeout(5000) });
  assert.equal((await request(`${adminRooms}/${first.roomId}/members/${guest.memberId}`, { method: 'DELETE', cookie })).status, 200);
  assert.equal((await kicked).roomId, first.roomId);
  await guestClosed;
  let freedLease;
  for (let retry = 0; retry < 10 && !freedLease?.success; retry++) {
    freedLease = await registry.reserveSocket(first.roomId, socketAddress);
    if (!freedLease.success) await pause(50);
  }
  assert.equal(freedLease.success, true);
  const denied = await request(`/api/rooms/${first.roomId}/members`, {
    method: 'POST', body: { userName: 'Guest', operationId: randomUUID() }, address: '192.0.2.20',
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'BANNED');

  const closed = receive(host.socket, message => message.type === 'roomExpired');
  assert.equal((await request(`${adminRooms}/${first.roomId}`, { method: 'DELETE', cookie })).status, 200);
  assert.equal((await closed).roomId, first.roomId);
  const second = await createRoom('Second');
  const secondHost = await connect(second.roomId, second.token);
  await createRoom('Pending room');
  const reset = receive(secondHost.socket, message => message.type === 'roomExpired');
  const clear = await request(adminRooms, { method: 'DELETE', cookie });
  assert.deepEqual(await clear.json(), { success: true, closedCount: 2 });
  assert.equal((await reset).message, 'Server reset.');
  assert.deepEqual((await (await request(adminRooms, { cookie })).json()).adminData, {});

  const logout = await request(adminSession, { method: 'DELETE', cookie });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal((await request(adminRooms, { cookie })).status, 401);
});
