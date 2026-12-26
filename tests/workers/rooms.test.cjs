const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { createTestHarness } = require('wrangler');

function nextMessage(socket, match) {
  const timeout = AbortSignal.timeout(5000);
  return new Promise((resolve, reject) => {
    timeout.addEventListener('abort', () => reject(new Error('Timed out waiting for a Worker message')), { once: true });
    function receive(event) {
      const message = JSON.parse(event.data);
      if (!match(message)) return;
      socket.removeEventListener('message', receive);
      resolve(message.payload);
    }
    socket.addEventListener('message', receive, { signal: timeout });
  });
}

function command(socket, type, payload) {
  const requestId = randomUUID();
  const response = nextMessage(socket, message => message.type === 'ack' && message.requestId === requestId);
  socket.send(JSON.stringify({ version: 1, type, requestId, payload }));
  return response;
}

test('Worker rooms deduplicate creation, keep ballots private, and recover persisted membership', { timeout: 30000 }, async t => {
  const server = createTestHarness({ workers: [{ configPath: './wrangler.jsonc' }] });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.close();
    await server.close();
  });
  const { url } = await server.listen();
  const origin = url.origin;
  async function post(path, body) {
    const response = await fetch(new URL(path, url), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function connect(roomId, token) {
    const endpoint = new URL(`/ws/${roomId}`, url);
    endpoint.protocol = 'ws:';
    const socket = new WebSocket(endpoint, { headers: { Origin: origin } });
    sockets.push(socket);
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
    const identity = await command(socket, 'resume', { token });
    assert.equal(identity.success, true);
    return { socket, identity };
  }

  const create = { roomName: 'Worker test', userName: 'Host', maxUsers: 2, operationId: randomUUID() };
  const { roomId, token } = await post('/api/rooms', create);
  assert.deepEqual(await post('/api/rooms', create), { success: true, roomId, token });
  let host = await connect(roomId, token);
  const join = { operationId: randomUUID(), userName: 'Guest' };
  const guestTicket = await post(`/api/rooms/${roomId}/members`, join);
  assert.deepEqual(await post(`/api/rooms/${roomId}/members`, join), guestTicket);
  const guest = await connect(roomId, guestTicket.token);
  const guestId = guest.identity.memberId;
  const originalHostId = host.identity.memberId;
  const round = { roomId, roundId: 1 };
  const hidden = nextMessage(host.socket, message => message.type === 'roomStateUpdated' && message.payload.users[guestId]?.hasVoted);
  assert.equal((await command(guest.socket, 'vote', { ...round, vote: '5' })).success, true);
  assert.equal((await hidden).users[guestId].vote, null);
  assert.equal((await command(guest.socket, 'showVotes', round)).code, 'FORBIDDEN');

  const oldClose = once(host.socket, 'close', { signal: AbortSignal.timeout(5000) });
  host.socket.close();
  await oldClose;
  await server.getWorker().evictDurableObject('ROOMS', { name: roomId, webSockets: 'hibernate' });
  host = await connect(roomId, token);
  assert.equal(host.identity.memberId, originalHostId);
  assert.equal(host.identity.snapshot.owner, originalHostId);
  assert.equal(host.identity.snapshot.users[guestId].hasVoted, true);
  assert.equal(host.identity.snapshot.users[guestId].vote, null);
  const revealed = nextMessage(guest.socket, message => message.type === 'roomStateUpdated' && message.payload.votesVisible);
  assert.equal((await command(host.socket, 'showVotes', round)).success, true);
  assert.equal((await revealed).users[guestId].vote, '5');

  assert.equal((await command(host.socket, 'leaveRoom', { roomId })).success, true);
  assert.equal((await command(guest.socket, 'leaveRoom', { roomId })).success, true);
  const check = await fetch(new URL(`/api/rooms/${roomId}`, url));
  assert.equal((await check.json()).exists, false);
});
