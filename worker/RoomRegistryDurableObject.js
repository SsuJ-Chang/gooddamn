import { DurableObject } from 'cloudflare:workers';
import rules from '../server/domain/roomRules.js';
import validation from '../server/domain/roomValidation.js';
import { JOIN_RESERVATION_MS } from '../src/lib/workerRoomTiming.js';
import { failure, missingRoom } from './roomProtocol.js';
import { recordEvent, reserveWindow } from './access.js';
import { endAdminSession, hasAdminSession, loginAdmin, unauthorized } from './adminSessions.js';
import { releaseSockets, reserveSocket, runRoomBatches } from './socketLimits.js';

const OPERATION_TTL = 2 * 60_000;

export class RoomRegistryDurableObject extends DurableObject {
  async create({ operationId, roomName, userName, maxUsers }, address) {
    const storage = this.ctx.storage.kv;
    const now = Date.now();
    const rooms = storage.get('rooms') ?? new Map();
    const operations = storage.get('operations') ?? new Map();
    const creations = storage.get('creations') ?? new Map();
    for (const [id, room] of rooms) {
      if (room.expiresAt <= now || (!room.ready && room.createdAt + JOIN_RESERVATION_MS <= now)) rooms.delete(id);
    }
    for (const [key, entry] of operations) if (entry.expiresAt <= now) operations.delete(key);
    for (const [key, entry] of creations) if (entry.expiresAt <= now) creations.delete(key);

    const previous = operations.get(operationId);
    const name = validation.normalizeName(roomName, 'New Room');
    const ownerName = validation.normalizeName(userName);
    const capacity = maxUsers ?? rules.MAX_USERS;
    let room = previous && rooms.get(previous.roomId);
    if (previous) {
      if (!room) return missingRoom();
      if (room.requestedName !== name || room.ownerName !== ownerName || room.maxUsers !== capacity) {
        return failure('CONFLICT', 'Room creation request has changed.');
      }
    } else {
      if (rooms.size >= rules.MAX_ROOMS || operations.size >= 5000) {
        recordEvent('room_capacity_limited');
        return failure('ROOM_LIMIT', 'Room limit reached.');
      }
      const window = creations.get(address) ?? { count: 0, expiresAt: now + 60_000 };
      if (window.count >= 5 || (!creations.has(address) && creations.size >= 5000)) {
        recordEvent('room_creation_limited');
        return failure('RATE_LIMITED', 'Too many room creations. Try again later.');
      }
      window.count++;
      creations.set(address, window);
      room = {
        id: crypto.randomUUID(), ownerId: crypto.randomUUID(), token: crypto.randomUUID(),
        name: rules.uniqueRoomName(name, new Set([...rooms.values()].map(entry => entry.name))),
        requestedName: name, ownerName, maxUsers: capacity, address,
        createdAt: now, expiresAt: now + rules.ROOM_DURATION_MS, ready: false,
      };
      rooms.set(room.id, room);
      operations.set(operationId, { roomId: room.id, expiresAt: now + OPERATION_TTL });
      this.ctx.storage.transactionSync(() => {
        storage.put('rooms', rooms);
        storage.put('operations', operations);
        storage.put('creations', creations);
      });
    }

    if (!room.ready) {
      if (!await this.env.ROOMS.getByName(room.id).initialize(room)) {
        this.release(room.id);
        return missingRoom();
      }
      // Other creates or room closures can finish while the room object initializes.
      const currentRooms = storage.get('rooms');
      const current = currentRooms.get(room.id);
      if (!current) return missingRoom();
      current.ready = true;
      storage.put('rooms', currentRooms);
    }
    return { success: true, roomId: room.id, token: room.token };
  }

  release(roomId) {
    const storage = this.ctx.storage.kv;
    const rooms = storage.get('rooms');
    if (rooms?.delete(roomId)) storage.put('rooms', rooms);
  }

  reserveSocket(roomId, address) {
    const storage = this.ctx.storage.kv;
    const room = storage.get('rooms')?.get(roomId);
    if (!room?.ready || room.expiresAt <= Date.now()) return missingRoom();
    return reserveSocket(storage, this.env, roomId, address);
  }

  releaseSocket(id) {
    releaseSockets(this.ctx.storage.kv, [id]);
  }

  reserveSocketMessages(address) {
    // Allocate small batches so vote messages do not each need a Registry RPC.
    return reserveWindow(this.ctx.storage.kv, 'socketMessages', address, 300, 10_000, 5);
  }

  adminLogin(password, address, previousToken) {
    return loginAdmin(this.ctx.storage.kv, this.env.ADMIN_PASSWORD, password, address, previousToken);
  }

  adminLogout(token) {
    endAdminSession(this.ctx.storage.kv, token);
    return { success: true };
  }

  async adminList(token) {
    const storage = this.ctx.storage.kv;
    if (!hasAdminSession(storage, token)) return unauthorized();
    const rooms = storage.get('rooms') ?? new Map();
    const ids = [...rooms.values()].filter(room => room.ready && room.expiresAt > Date.now()).map(room => room.id);
    const results = await runRoomBatches(ids, id => this.env.ROOMS.getByName(id).adminSummary());
    if (!hasAdminSession(storage, token)) return unauthorized();
    if (results.some(result => result.status === 'rejected')) {
      recordEvent('admin_list_failed');
      return failure('UNAVAILABLE', 'Some rooms could not be loaded. Please try again.');
    }
    const adminData = Object.fromEntries(results.flatMap(({ value }) => value ? [[value.id, value]] : []));
    return { success: true, adminData };
  }

  async adminDeleteRoom(token, roomId) {
    const storage = this.ctx.storage.kv;
    if (!hasAdminSession(storage, token)) return unauthorized();
    const room = storage.get('rooms')?.get(roomId);
    if (!room) return missingRoom();
    await this.env.ROOMS.getByName(roomId).adminClose(roomId, room.createdAt, 'God closed room.');
    this.release(roomId);
    recordEvent('admin_room_closed');
    return { success: true };
  }

  async adminDeleteUser(token, roomId, memberId) {
    const storage = this.ctx.storage.kv;
    if (!hasAdminSession(storage, token)) return unauthorized();
    if (!storage.get('rooms')?.has(roomId)) return missingRoom();
    const result = await this.env.ROOMS.getByName(roomId).adminKick(memberId);
    if (result.success) recordEvent('admin_member_kicked');
    return result;
  }

  async adminClear(token) {
    const storage = this.ctx.storage.kv;
    if (!hasAdminSession(storage, token)) return unauthorized();
    const rooms = storage.get('rooms') ?? new Map();
    const ids = [...rooms.keys()];
    const results = await runRoomBatches(ids, id => this.env.ROOMS.getByName(id)
      .adminClose(id, rooms.get(id).createdAt, 'Server reset.'));
    const failedRoomIds = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') this.release(ids[index]);
      else failedRoomIds.push(ids[index]);
    });
    const closedCount = ids.length - failedRoomIds.length;
    recordEvent('admin_clear_rooms', { closedCount, failedCount: failedRoomIds.length });
    return failedRoomIds.length
      ? { ...failure('ADMIN_PARTIAL', `${failedRoomIds.length} room(s) could not be closed. Please try again.`), failedRoomIds, closedCount }
      : { success: true, closedCount };
  }
}
