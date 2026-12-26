const assert = require('node:assert/strict');
const { test } = require('node:test');
const { allowOrigin, reserveWindow } = require('../../worker/access.js');
const { releaseSockets, reserveSocket, runRoomBatches } = require('../../worker/socketLimits.js');

function memoryStorage() {
  const values = new Map();
  return {
    get: key => structuredClone(values.get(key)),
    put: (key, value) => values.set(key, structuredClone(value)),
  };
}

test('Workers origins require HTTPS allowlist outside local preview and reject cross-site writes', () => {
  const site = new URL('https://gooddamn.example');
  const same = new Request(site, { headers: { Origin: site.origin } });
  assert.equal(allowOrigin(same, site, {}), false);
  assert.equal(allowOrigin(same, site, { CLIENT_ORIGIN: site.origin }), true);
  const local = new URL('http://127.0.0.1:8787');
  assert.equal(allowOrigin(new Request(local, { headers: { Origin: local.origin } }), local, {}), true);
  assert.equal(allowOrigin(new Request(local), local, {}), false);
  const foreign = new Request(site, { headers: { Origin: 'https://other.example' } });
  assert.equal(allowOrigin(foreign, site, { CLIENT_ORIGIN: site.origin }), false);
});

test('connection reservations enforce per-address and global limits and reclaim stale grants', async () => {
  const storage = memoryStorage();
  const live = new Set();
  const env = { ROOMS: { getByName: () => ({ activeSocketLeases: () => [...live] }) } };
  let time = 1000;
  const clock = () => time;
  const grants = await Promise.all(Array.from({ length: 51 }, () => reserveSocket(storage, env, 'room-a', 'local', clock)));
  assert.equal(grants.filter(result => result.success).length, 50);
  assert.equal(grants[50].code, 'RATE_LIMITED');
  const first = grants[0].id;
  live.add(first);
  const nextId = grants[1].id;
  releaseSockets(storage, [nextId]);
  assert.equal((await reserveSocket(storage, env, 'room-a', 'local', clock)).success, true);
  time += 31000;
  assert.equal((await reserveSocket(storage, env, 'room-a', 'local', clock)).success, true);
  assert.equal(storage.get('socketLeases').size, 2);
  assert.equal(storage.get('socketLeases').has(first), true);

  const fresh = memoryStorage();
  const results = await Promise.all(Array.from({ length: 501 }, (_, i) => reserveSocket(fresh, env, 'room-b', `client-${i}`, clock)));
  assert.equal(results.filter(result => result.success).length, 500);
  assert.equal(results[500].code, 'RATE_LIMITED');
});

test('cross-room batches preserve failures and shared message grants never exceed a window', async () => {
  const result = await runRoomBatches(['a', 'b', 'c'], id => {
    if (id === 'b') throw new Error('Unavailable');
    return id;
  });
  assert.deepEqual(result.map(item => item.status), ['fulfilled', 'rejected', 'fulfilled']);

  const storage = memoryStorage();
  const units = Array.from({ length: 61 }, () => reserveWindow(storage, 'messages', 'local', 300, 10000, 5, 10).units);
  assert.equal(units.reduce((sum, grant) => sum + grant), 300);
  assert.equal(units.at(-1), 0);
  assert.equal(reserveWindow(storage, 'messages', 'local', 300, 10000, 5, 10000).units, 5);
});
