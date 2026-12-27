import { recordEvent, reserveWindow } from './access.js';
import { failure } from './roomProtocol.js';

export const SOCKET_LEASE_MS = 30_000;
const GLOBAL_LIMIT = 500;
const ADDRESS_LIMIT = 50;
const LEASES = 'socketLeases';

export async function runRoomBatches(ids, action) {
  const results = [];
  for (let offset = 0; offset < ids.length; offset += 5) {
    const batch = ids.slice(offset, offset + 5);
    results.push(...await Promise.allSettled(batch.map(id => Promise.resolve().then(() => action(id)))));
  }
  return results;
}

export function releaseSockets(storage, ids) {
  const leases = storage.get(LEASES);
  if (!leases) return;
  let changed = false;
  for (const id of ids) if (leases.delete(id)) changed = true;
  if (changed) storage.put(LEASES, leases);
}

function atCapacity(leases, address) {
  return leases.size >= GLOBAL_LIMIT || [...leases.values()].filter(lease => lease.address === address).length >= ADDRESS_LIMIT;
}

async function reconcile(storage, env, leases, now) {
  const byRoom = new Map();
  for (const [id, lease] of leases) {
    if (lease.expiresAt > now) continue;
    if (!byRoom.has(lease.roomId)) byRoom.set(lease.roomId, []);
    byRoom.get(lease.roomId).push(id);
  }
  const roomIds = [...byRoom.keys()];
  const results = await runRoomBatches(roomIds, id => env.ROOMS.getByName(id).activeSocketLeases());
  const stale = [];
  results.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    const active = new Set(result.value);
    for (const id of byRoom.get(roomIds[index])) if (!active.has(id)) stale.push(id);
  });
  releaseSockets(storage, stale);
  if (stale.length) recordEvent('socket_leases_reclaimed', { count: stale.length });
}

export async function reserveSocket(storage, env, roomId, address, now = Date.now) {
  if (!reserveWindow(storage, 'socketHandshakes', address, 80, 60_000, 1, now()).units) {
    recordEvent('socket_handshake_limited');
    return failure('RATE_LIMITED', 'Too many connection attempts.');
  }
  let leases = storage.get(LEASES) ?? new Map();
  if (atCapacity(leases, address)) {
    await reconcile(storage, env, leases, now());
    leases = storage.get(LEASES) ?? new Map();
  }
  if (atCapacity(leases, address)) {
    recordEvent('socket_capacity_limited');
    return failure('RATE_LIMITED', 'Too many connections.');
  }
  const id = crypto.randomUUID();
  const expiresAt = now() + SOCKET_LEASE_MS;
  leases.set(id, { roomId, address, expiresAt });
  storage.put(LEASES, leases);
  return { success: true, id, expiresAt };
}
