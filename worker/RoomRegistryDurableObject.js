import { DurableObject } from 'cloudflare:workers';
import rules from '../server/domain/roomRules.js';
import validation from '../server/domain/roomValidation.js';
import { JOIN_RESERVATION_MS } from '../src/lib/workerRoomTiming.js';
import { failure, missingRoom } from './roomProtocol.js';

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
        return failure('ROOM_LIMIT', 'Room limit reached.');
      }
      const window = creations.get(address) ?? { count: 0, expiresAt: now + 60_000 };
      if (window.count >= 5 || (!creations.has(address) && creations.size >= 5000)) {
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
      if (!await this.env.ROOMS.getByName(room.id).initialize(room)) return missingRoom();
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
}
