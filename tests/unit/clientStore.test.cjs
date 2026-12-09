const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const tick = () => new Promise(resolve => setImmediate(resolve));

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.connected = false;
    this.active = false;
    this.id = 'client-1';
    this.calls = [];
    this.connectCalls = 0;
  }
  connect() { this.connectCalls++; this.active = true; }
  open() { this.connected = true; this.emit('connect'); }
  disconnect() {
    this.active = false;
    if (!this.connected) return;
    this.connected = false;
    this.emit('disconnect');
  }
  timeout() { return this; }
  emitWithAck(event, payload) {
    return new Promise((resolve, reject) => this.calls.push({ event, payload, resolve, reject }));
  }
}
async function setup(t) {
  const { createClientStore } = await import('../../src/store/createClientStore.js');
  const socket = new FakeSocket();
  const { store, dispose } = createClientStore(socket, 1000);
  t.after(dispose);
  return { socket, store, state: store.getState };
}

test('shares connection wait, registers name once and deduplicates room creation', async t => {
  const { socket, state } = await setup(t);
  state().setName('Alice');
  const first = state().createRoom('Planning');
  assert.equal(state().createRoom('Planning'), first);
  assert.equal(socket.listenerCount('connect'), 2);
  assert.equal(socket.connectCalls, 1);
  socket.open();
  await tick();
  assert.deepEqual(socket.calls.map(c => c.event), ['register', 'createRoom']);
  socket.calls[0].resolve({ success: true });
  socket.calls[1].resolve({ success: true, roomId: 'room' });
  await first;
  assert.equal(socket.listenerCount('connect'), 1);
  state().connect();
  assert.equal(socket.listenerCount('connect'), 1);
});

test('room checks ignore obsolete replies and coalesce duplicate checks', async t => {
  const { socket, state } = await setup(t);
  state().connect();
  socket.open();
  const first = state().checkRoom('a');
  assert.equal(state().checkRoom('a'), first);
  const next = state().checkRoom('b');
  await tick();
  socket.calls[1].resolve({ success: true, exists: true, roomData: { id: 'b' } });
  await next;
  socket.calls[0].resolve({ success: true, exists: false });
  await first;
  assert.equal(state().roomCheckId, 'b');
  assert.equal(state().roomExists, true);
  assert.equal(state().roomCheckLoading, false);
});

test('logout ignores late authentication acknowledgment and admin events', async t => {
  const { socket, state } = await setup(t);
  state().connect();
  socket.open();
  const login = state().adminAuth('secret');
  await tick();
  const logout = state().adminLogout();
  await tick();
  socket.calls[1].resolve({ success: true });
  await logout;
  socket.calls[0].resolve({ success: true });
  await login;
  socket.emit('adminDataUpdated', { sensitive: true });
  assert.equal(state().adminIsAuthenticated, false);
  assert.equal(state().adminAuthPending, false);
  assert.equal(state().adminData, null);
});

test('disconnect clears membership and blocks replay of pending operations', async t => {
  const { socket, state } = await setup(t);
  state().connect();
  socket.open();
  const check = state().checkRoom('a');
  await tick();
  socket.disconnect();
  socket.open();
  socket.calls[0].resolve({ success: true, exists: true });
  await check;
  assert.equal(state().roomCheckId, null);
  assert.equal(state().roomCheckLoading, false);
  socket.disconnect();
  await assert.rejects(state().emitWhenConnected('vote', { roomId: 'a' }), /Connection lost/);
  assert.equal(socket.calls.length, 1);
});

test('admin polling coalesces only in-flight requests and listeners are disposed', async () => {
  const { createClientStore } = await import('../../src/store/createClientStore.js');
  const socket = new FakeSocket();
  const { store, dispose } = createClientStore(socket, 1000);
  const unrelated = () => {};
  socket.on('connect', unrelated);
  try {
    store.getState().connect();
    socket.open();
    const login = store.getState().adminAuth('secret');
    await tick();
    socket.calls[0].resolve({ success: true });
    await login;
    const first = store.getState().fetchAdminData();
    assert.equal(store.getState().fetchAdminData(), first);
    await tick();
    socket.calls[1].resolve({ success: true });
    await first;
    const second = store.getState().fetchAdminData();
    await tick();
    socket.calls[2].resolve({ success: true });
    await second;
  } finally {
    dispose();
  }
  assert.equal(socket.listenerCount('connect'), 1);
  assert.equal(socket.listenerCount('disconnect'), 0);
  assert.equal(socket.listenerCount('roomStateUpdated'), 0);
});

test('timed-out room creation is not retried and releases uncertain membership', async t => {
  const { socket, state } = await setup(t);
  state().connect();
  socket.open();
  const creation = state().createRoom('Planning');
  await tick();
  socket.calls[0].reject(new Error('operation has timed out'));
  await creation;
  assert.equal(socket.connected, false);
  assert.equal(socket.calls.length, 1);
  assert.match(state().error.message, /timed out/);
});

test('connection wait timeout and disposal release temporary listeners', async () => {
  const { createSocketRequest } = await import('../../src/lib/socketRequest.js');
  const socket = new FakeSocket();
  const request = createSocketRequest(socket, 20);
  await assert.rejects(request.send('checkRoom', {}), /timed out/);
  assert.equal(socket.listenerCount('connect'), 0);
  const pending = request.send('checkRoom', {});
  request.cancel();
  await assert.rejects(pending, /Connection lost/);
  assert.equal(socket.listenerCount('connect'), 0);
  socket.open();
  assert.equal(socket.calls.length, 0);
});
