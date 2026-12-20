import { DurableObject } from 'cloudflare:workers';
import rules from '../server/domain/roomRules.js';
import validators from '../server/domain/roomValidation.js';
import voting from '../server/domain/votingRules.js';
import { JOIN_RESERVATION_MS, MEMBER_RECONNECT_MS } from '../src/lib/workerRoomTiming.js';
import { AUTH_TIMEOUT_MS, failure, invalidRequest, missingRoom, PROTOCOL_VERSION, readCommand, registryStub } from './roomProtocol.js';
import { recordEvent } from './access.js';

const voteCommands = new Map([
  ['vote', voting.castVote], ['showVotes', voting.revealVotes], ['resetVotes', voting.resetVotes],
]);

function send(socket, type, payload, requestId) {
  if (socket.readyState !== 1) return;
  try {
    socket.send(JSON.stringify({ version: PROTOCOL_VERSION, type, requestId, payload }));
  } catch {
    // A closing connection can disappear during a broadcast to the room.
  }
}

function close(socket, code = 1000, reason = '') {
  if (socket.readyState < 3) socket.close(code, reason);
}

export class RoomDurableObject extends DurableObject {
  #messageQueue = new WeakMap();

  initialize({ id, name, ownerId, ownerName, maxUsers, createdAt, token, address }) {
    if (createdAt + JOIN_RESERVATION_MS <= Date.now()) return false;
    const existing = this.ctx.storage.kv.get('record');
    if (existing) return Boolean(existing.room);
    const room = rules.createRoomState({ id, name, ownerId, maxUsers, now: createdAt });
    const sessions = new Map([[ownerId, { token, name: ownerName, address, reconnectBy: createdAt + JOIN_RESERVATION_MS }]]);
    this.#save({ room, sessions, bans: new Map(), revision: 0, active: false });
    return true;
  }

  summary() {
    const record = this.#load();
    return record?.active ? { id: record.room.id, name: record.room.name } : null;
  }

  join({ operationId, userName }, address) {
    const record = this.#load();
    if (!record?.active) return missingRoom();
    const name = validators.normalizeName(userName);
    const prior = [...record.sessions.values()].find(session => session.operationId === operationId);
    if (prior) return prior.name === name
      ? { success: true, roomId: record.room.id, token: prior.token }
      : failure('CONFLICT', 'Room join request has changed.');
    if (record.sessions.size >= record.room.maxUsers) return failure('ROOM_FULL', 'Room is full.');
    if (record.bans.has(`name:${name}`) || record.bans.has(`addr:${address}`)) return failure('BANNED', 'Access denied.');

    const token = crypto.randomUUID();
    record.sessions.set(crypto.randomUUID(), { token, operationId, name, address, reconnectBy: Date.now() + JOIN_RESERVATION_MS });
    this.#save(record);
    return { success: true, roomId: record.room.id, token };
  }

  fetch(request) {
    const leaseId = request.headers.get('X-Gooddamn-Lease');
    const address = request.headers.get('X-Gooddamn-Address');
    const expiresAt = Number(request.headers.get('X-Gooddamn-Lease-Expires'));
    if (!validators.isRoomId(leaseId) || !address || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
      return Response.json(failure('RATE_LIMITED', 'Connection reservation expired.'), { status: 429 });
    }
    const record = this.#load();
    if (!record) return Response.json(missingRoom(), { status: 404 });
    if (this.ctx.getWebSockets().filter(socket => socket.readyState === 1).length >= rules.MAX_USERS * 3) {
      return Response.json(failure('RATE_LIMITED', 'Too many connections.'), { status: 429 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ authBy: Date.now() + AUTH_TIMEOUT_MS, leaseId, address });
    this.#schedule(record);
    return new Response(null, { status: 101, webSocket: client });
  }

  activeSocketLeases() {
    return this.ctx.getWebSockets().flatMap(socket => {
      const leaseId = socket.deserializeAttachment()?.leaseId;
      return socket.readyState === 1 && leaseId ? [leaseId] : [];
    });
  }

  adminSummary() {
    const record = this.#load();
    return record?.active ? rules.adminRoomView(record.room) : null;
  }

  adminClose(roomId, createdAt, reason) {
    const record = this.ctx.storage.kv.get('record');
    if (record?.room) this.#closeRoom(record, reason);
    else if (!record) this.#storeClosedRoom(roomId, createdAt);
  }

  adminKick(memberId) {
    const record = this.#load();
    if (!record) return missingRoom();
    if (!rules.isRoomMember(record.room, memberId)) return failure('USER_NOT_FOUND', 'User not found.');
    return this.#evictMember(record, memberId);
  }

  async webSocketMessage(socket, message) {
    const attachment = socket.deserializeAttachment();
    if (!attachment || socket.readyState !== 1) return;
    const now = Date.now();
    if (attachment.windowEnds <= now || !attachment.windowEnds) {
      attachment.count = 0;
      attachment.windowEnds = now + 10_000;
    }
    if (++attachment.count > 100) {
      recordEvent('socket_event_limited');
      return close(socket, 1008, 'RATE_LIMITED');
    }
    socket.serializeAttachment(attachment);

    const previous = this.#messageQueue.get(socket) ?? Promise.resolve();
    const pending = previous.then(() => this.#handleMessage(socket, message)).catch(() => {
      recordEvent('socket_event_failed');
      close(socket, 1011, 'Connection error');
    });
    this.#messageQueue.set(socket, pending);
    await pending;
    if (this.#messageQueue.get(socket) === pending) this.#messageQueue.delete(socket);
  }

  async #handleMessage(socket, message) {
    if (socket.readyState !== 1) return;
    let attachment = socket.deserializeAttachment();
    if (!attachment?.address) return close(socket, 1008, 'INVALID_REQUEST');
    if (!attachment.credits || attachment.creditsUntil <= Date.now()) {
      const registry = registryStub(this.env);
      let grant = await registry.reserveSocketMessages(attachment.address);
      if (grant.expiresAt <= Date.now() && socket.readyState === 1) grant = await registry.reserveSocketMessages(attachment.address);
      if (socket.readyState !== 1) return;
      if (!grant.units || grant.expiresAt <= Date.now()) {
        recordEvent('socket_address_limited');
        return close(socket, 1008, 'RATE_LIMITED');
      }
      attachment = socket.deserializeAttachment();
      attachment.credits = grant.units;
      attachment.creditsUntil = grant.expiresAt;
    }
    attachment.credits--;
    socket.serializeAttachment(attachment);

    const record = this.#load();
    if (!record) return close(socket, 1008, 'ROOM_NOT_FOUND');
    if (socket.readyState !== 1) return;
    const command = readCommand(message);
    if (!command) {
      recordEvent('socket_invalid_request');
      return close(socket, 1008, 'INVALID_REQUEST');
    }
    const { requestId, type, payload } = command;
    if (!attachment.memberId) {
      const outcome = type === 'resume' && validators.isRoomId(payload.token)
        ? this.#resume(record, socket, payload.token, attachment)
        : invalidRequest();
      send(socket, 'ack', outcome, requestId);
      if (!outcome.success) {
        recordEvent('room_resume_denied');
        close(socket, 1008, outcome.code);
      }
      return;
    }

    const { room, sessions } = record;
    const { memberId, connectionId } = attachment;
    if (sessions.get(memberId)?.connectionId !== connectionId) return close(socket, 1008, 'STALE_CONNECTION');
    if (payload.roomId !== room.id) return send(socket, 'ack', invalidRequest(), requestId);
    if (type === 'sync') {
      return send(socket, 'ack', { success: true, snapshot: this.#snapshot(record, memberId) }, requestId);
    }

    if (type === 'leaveRoom') {
      this.#removeMember(record, memberId);
      this.#afterRemoval(record, socket);
      send(socket, 'ack', { success: true }, requestId);
      close(socket);
      return;
    }
    if (type === 'kickUser') {
      const result = this.#kick(record, memberId, payload.targetSocketId);
      send(socket, 'ack', result, requestId);
      return;
    }
    const apply = voteCommands.get(type);
    if (!apply || !validators.roundPayload(payload)) return send(socket, 'ack', invalidRequest(), requestId);
    const result = apply(room, memberId, payload);
    if (result.success && result.changed) this.#publish(record, undefined, false);
    send(socket, 'ack', result.success ? { success: true } : result, requestId);
  }

  webSocketClose(socket) {
    this.#disconnect(socket);
    this.#releaseSocket(socket);
    close(socket);
  }

  webSocketError(socket) {
    this.#disconnect(socket);
    this.#releaseSocket(socket);
    close(socket, 1011, 'Connection error');
  }

  #releaseSocket(socket) {
    const id = socket.deserializeAttachment()?.leaseId;
    if (!id) return;
    this.ctx.waitUntil(registryStub(this.env).releaseSocket(id).catch(() => {
      // The Registry reconciles stale grants against open room sockets at capacity.
      recordEvent('socket_lease_release_failed');
    }));
  }

  async alarm() {
    const room = this.#load();
    if (room) {
      await this.#schedule(room);
      return;
    }
    const storage = this.ctx.storage.kv;
    const closed = storage.get('record');
    if (!closed) return;
    await registryStub(this.env).release(closed.id);
    if (closed.retainUntil > Date.now()) await this.ctx.storage.setAlarm(closed.retainUntil);
    else storage.delete('record');
  }

  #load() {
    const record = this.ctx.storage.kv.get('record');
    if (!record?.room) return null;
    const now = Date.now();
    if (rules.isRoomExpired(record.room, now)) {
      this.#closeRoom(record, 'Room expired.');
      return null;
    }

    const activeConnections = new Set();
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== 1) continue;
      const attachment = socket.deserializeAttachment();
      if (attachment?.connectionId) activeConnections.add(attachment.connectionId);
      else if (attachment?.authBy <= now) close(socket, 1008, 'AUTH_TIMEOUT');
    }
    let changed = false;
    let updated = false;
    for (const [id, session] of record.sessions) {
      if (session.connectionId && !activeConnections.has(session.connectionId)) {
        delete session.connectionId;
        session.reconnectBy = now + MEMBER_RECONNECT_MS;
        updated = true;
      }
      if (session.reconnectBy <= now) {
        changed = this.#removeMember(record, id) || changed;
        updated = true;
      }
    }
    for (const [key, expiresAt] of record.bans) {
      if (expiresAt <= now) {
        record.bans.delete(key);
        updated = true;
      }
    }
    if (this.#isEmpty(record)) {
      this.#closeRoom(record, 'Room empty.');
      return null;
    }
    if (changed) this.#publish(record);
    else if (updated) this.#save(record);
    return record;
  }

  #resume(record, socket, token, attachment) {
    const entry = [...record.sessions].find(([, session]) => session.token === token);
    if (!entry) return failure('UNAUTHORIZED', 'Room membership has expired. Please rejoin.');
    const [memberId, session] = entry;
    const oldConnection = session.connectionId;
    session.connectionId = attachment.leaseId;
    delete session.reconnectBy;
    delete attachment.authBy;
    socket.serializeAttachment({ ...attachment, memberId, connectionId: session.connectionId });
    if (oldConnection) {
      const oldSocket = this.ctx.getWebSockets().find(peer => peer.deserializeAttachment()?.connectionId === oldConnection);
      if (oldSocket) close(oldSocket, 1008, 'STALE_CONNECTION');
    }
    if (!rules.isRoomMember(record.room, memberId)) {
      rules.addRoomMember(record.room, memberId, session.name);
      record.active = true;
      this.#publish(record, socket);
    } else {
      this.#save(record);
    }
    return { success: true, memberId, snapshot: this.#snapshot(record, memberId) };
  }

  #disconnect(socket) {
    const record = this.#load();
    const attachment = socket.deserializeAttachment();
    const session = record?.sessions.get(attachment?.memberId);
    if (!session || session.connectionId !== attachment.connectionId) return;
    delete session.connectionId;
    session.reconnectBy = Date.now() + MEMBER_RECONNECT_MS;
    this.#save(record);
  }

  #kick(record, memberId, targetId) {
    if (!validators.isUserId(targetId) || !rules.canKickRoomMember(record.room, memberId, targetId)) {
      return failure('FORBIDDEN', 'Not authorized to kick this user.');
    }
    return this.#evictMember(record, targetId);
  }

  #evictMember(record, targetId) {
    const target = record.sessions.get(targetId);
    const targetSocket = this.ctx.getWebSockets().find(socket =>
      socket.deserializeAttachment()?.connectionId === target.connectionId && target.connectionId !== undefined);
    const expiresAt = Date.now() + rules.BAN_DURATION_MS;
    record.bans.set(`name:${target.name}`, expiresAt);
    if (target.address !== 'unknown') record.bans.set(`addr:${target.address}`, expiresAt);
    this.#removeMember(record, targetId);
    this.#afterRemoval(record, targetSocket);
    if (targetSocket) {
      send(targetSocket, 'kicked', { roomId: record.room.id });
      close(targetSocket);
    }
    return { success: true };
  }

  #removeMember(record, id) {
    record.sessions.delete(id);
    return rules.removeRoomMember(record.room, id);
  }

  #isEmpty(record) {
    return !record.sessions.size || (record.active && !record.room.users.size);
  }

  #afterRemoval(record, except) {
    if (this.#isEmpty(record)) this.#closeRoom(record, 'Room empty.', except);
    else this.#publish(record);
  }

  #snapshot(record, memberId) {
    return { ...rules.roomView(record.room, memberId), revision: record.revision };
  }

  #publish(record, except, reschedule = true) {
    record.revision++;
    this.#save(record, reschedule);
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment();
      const session = record.sessions.get(attachment?.memberId);
      if (socket !== except && session && session.connectionId === attachment.connectionId) {
        send(socket, 'roomStateUpdated', this.#snapshot(record, attachment.memberId));
      }
    }
  }

  #save(record, reschedule = true) {
    this.ctx.storage.kv.put('record', record);
    if (reschedule) this.ctx.waitUntil(this.#schedule(record));
  }

  #schedule(record) {
    const deadlines = [record.room.expiresAt, ...record.bans.values()];
    for (const session of record.sessions.values()) if (session.reconnectBy) deadlines.push(session.reconnectBy);
    for (const socket of this.ctx.getWebSockets()) {
      const authBy = socket.deserializeAttachment()?.authBy;
      if (socket.readyState === 1 && authBy) deadlines.push(authBy);
    }
    return this.ctx.storage.setAlarm(Math.min(...deadlines));
  }

  #closeRoom(record, reason, except) {
    const { id, createdAt } = record.room;
    this.#storeClosedRoom(id, createdAt, reason === 'Room expired.' ? 'room_expired' : 'room_closed');
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === except) continue;
      if (socket.deserializeAttachment()?.memberId) send(socket, 'roomExpired', { roomId: id, message: reason });
      close(socket, 1008, 'ROOM_NOT_FOUND');
    }
  }

  #storeClosedRoom(id, createdAt, event = 'room_closed') {
    this.ctx.storage.kv.put('record', { id, retainUntil: createdAt + JOIN_RESERVATION_MS });
    this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now()));
    recordEvent(event);
  }
}
