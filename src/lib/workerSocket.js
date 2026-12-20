import { JOIN_RESERVATION_MS, MEMBER_RECONNECT_MS } from './workerRoomTiming.js';
import { createWorkerAdmin } from './workerAdmin.js';

const VERSION = 1;
const SOCKET_TIMEOUT = 5000;
const FOREGROUND_CHECK_TIMEOUT = 2500;
const lostConnection = () => new Error('Connection lost. Please try again.');

export function createWorkerSocket() {
  const listeners = new Map();
  const adminRequest = createWorkerAdmin();
  let connected = false;
  let session;
  let wire;
  let reconnectTimer;
  let revision = -1;
  let pendingRoomRequest;

  function emit(event, payload) {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
  }

  function on(event, listener) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(listener);
  }

  function off(event, listener) {
    const group = listeners.get(event);
    group?.delete(listener);
    if (!group?.size) listeners.delete(event);
  }

  function once(event, listener) {
    const wrapper = payload => {
      off(event, wrapper);
      listener(payload);
    };
    wrapper.original = listener;
    on(event, wrapper);
  }

  function showSnapshot(snapshot) {
    if (!snapshot || snapshot.id !== session?.roomId || snapshot.revision < revision) return;
    revision = snapshot.revision;
    emit('roomStateUpdated', snapshot);
  }

  function clearRoom() {
    clearTimeout(reconnectTimer);
    document.removeEventListener('visibilitychange', checkForegroundConnection);
    window.removeEventListener('pageshow', checkRestoredPage);
    const current = wire;
    session = undefined;
    revision = -1;
    if (current) {
      detachWire(current);
      current.ws.close();
    }
  }

  function endRoom(event, payload) {
    if (event) emit(event, payload);
    clearRoom();
    connected = false;
    emit('disconnect');
  }

  function onMessage(current, data) {
    if (wire !== current) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (message?.version !== VERSION) return;
    if (message.type === 'ack') current.pending.get(message.requestId)?.resolve(message.payload);
    if (message.type === 'roomStateUpdated' && current.authenticated) showSnapshot(message.payload);
    if (['roomExpired', 'kicked'].includes(message.type)) endRoom(message.type, message.payload);
  }

  function send(current, type, payload, timeout) {
    if (!current || current.ws.readyState !== WebSocket.OPEN || timeout <= 0) return Promise.reject(lostConnection());
    return new Promise((resolve, reject) => {
      const requestId = crypto.randomUUID();
      const finish = (callback, value) => {
        clearTimeout(timer);
        current.pending.delete(requestId);
        callback(value);
      };
      const timer = setTimeout(() => finish(reject, new Error('Request timed out.')), timeout);
      current.pending.set(requestId, { resolve: value => finish(resolve, value), reject: error => finish(reject, error) });
      try {
        current.ws.send(JSON.stringify({ version: VERSION, requestId, type, payload }));
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  function detachWire(current) {
    if (wire !== current) return false;
    wire = undefined;
    window.removeEventListener('offline', current.goOffline);
    for (const pending of current.pending.values()) pending.reject(lostConnection());
    return true;
  }

  function recoverRoom(target) {
    connected = false;
    emit('roomConnectionLost');
    scheduleReconnect(target, Date.now() + MEMBER_RECONNECT_MS, 250);
  }

  async function checkForegroundConnection() {
    const target = session;
    const current = wire;
    if (document.visibilityState !== 'visible' || !target || !current?.authenticated || current.checking) return;

    current.checking = true;
    try {
      const result = await send(current, 'sync', { roomId: target.roomId }, FOREGROUND_CHECK_TIMEOUT);
      if (!result?.success || result.snapshot?.id !== target.roomId) throw lostConnection();
      if (wire === current && session === target) showSnapshot(result.snapshot);
    } catch {
      if (session === target && detachWire(current)) {
        // Start recovery even when the browser still reports this WebSocket as open.
        recoverRoom(target);
        current.ws.close(4001, 'Foreground connection check failed');
      }
    } finally {
      current.checking = false;
    }
  }

  function checkRestoredPage(event) {
    if (event.persisted) checkForegroundConnection();
  }

  async function openRoom(target, timeout) {
    const url = new URL(`/ws/${target.roomId}`, window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const current = { ws: new WebSocket(url.href), pending: new Map(), authenticated: false };
    wire = current;
    const startedAt = Date.now();
    current.goOffline = () => current.ws.close(4000, 'Network went offline');
    window.addEventListener('offline', current.goOffline);
    current.ws.addEventListener('message', event => onMessage(current, event.data));
    current.ws.addEventListener('close', event => {
      if (!detachWire(current) || !current.authenticated) return;
      if (event.reason === 'STALE_CONNECTION') {
        return endRoom('roomError', { message: 'This room is connected in another window.' });
      }
      recoverRoom(target);
    });

    try {
      await new Promise((resolve, reject) => {
        const finish = callback => {
          clearTimeout(timer);
          current.ws.removeEventListener('open', opened);
          current.ws.removeEventListener('close', closed);
          callback();
        };
        const opened = () => finish(resolve);
        const closed = () => finish(() => reject(lostConnection()));
        const timer = setTimeout(closed, timeout);
        current.ws.addEventListener('open', opened, { once: true });
        current.ws.addEventListener('close', closed, { once: true });
      });
      const result = await send(current, 'resume', { token: target.token }, timeout - (Date.now() - startedAt));
      if (!result.success) {
        detachWire(current);
        current.ws.close();
        return result;
      }
      if (wire !== current || session !== target || current.ws.readyState !== WebSocket.OPEN) throw lostConnection();
      target.memberId = result.memberId;
      current.authenticated = true;
      connected = true;
      emit('connect');
      showSnapshot(result.snapshot);
      return { success: true, roomId: target.roomId };
    } catch (error) {
      detachWire(current);
      current.ws.close();
      throw error;
    }
  }

  function scheduleReconnect(target, deadline, delay) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      endRoom('roomError', { message: 'Connection lost. Please rejoin the room.' });
      return;
    }
    reconnectTimer = setTimeout(async () => {
      if (session !== target) return;
      try {
        const result = await openRoom(target, Math.min(SOCKET_TIMEOUT, Math.max(1, deadline - Date.now())));
        if (!result.success && session === target) endRoom('roomError', { message: result.message });
      } catch {
        if (session === target) scheduleReconnect(target, deadline, Math.min(delay * 2, 4000));
      }
    }, Math.min(delay, remaining));
  }

  async function json(path, body, timeout) {
    const options = { signal: AbortSignal.timeout(Math.max(1, timeout)), cache: 'no-store' };
    if (body) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    return (await fetch(path, options)).json();
  }

  function roomOperationId(path, payload) {
    const signature = JSON.stringify([path, payload]);
    if (pendingRoomRequest?.signature !== signature || pendingRoomRequest.expiresAt <= Date.now()) {
      pendingRoomRequest = { signature, operationId: crypto.randomUUID(), expiresAt: Date.now() + JOIN_RESERVATION_MS };
    }
    return pendingRoomRequest.operationId;
  }

  async function emitWithAck(type, payload, timeout) {
    if (type === 'register') return { success: true };
    if (type === 'checkRoom') return json(`/api/rooms/${encodeURIComponent(payload.roomId)}`, null, timeout);
    if (type === 'createRoom' || type === 'joinRoom') {
      if (session) return { success: false, code: 'ALREADY_IN_ROOM', message: 'Leave your current room first.' };
      const path = type === 'createRoom' ? '/api/rooms' : `/api/rooms/${encodeURIComponent(payload.roomId)}/members`;
      const startedAt = Date.now();
      const operationId = roomOperationId(path, payload);
      const result = await json(path, { ...payload, operationId }, timeout);
      if (!result.success) {
        if (result.code !== 'INTERNAL_ERROR') pendingRoomRequest = undefined;
        return result;
      }
      const target = { roomId: result.roomId, token: result.token };
      session = target;
      document.addEventListener('visibilitychange', checkForegroundConnection);
      window.addEventListener('pageshow', checkRestoredPage);
      try {
        const joined = await openRoom(target, Math.max(1, timeout - (Date.now() - startedAt)));
        pendingRoomRequest = undefined;
        if (!joined.success && session === target) clearRoom();
        return joined;
      } catch (error) {
        if (session === target) clearRoom();
        throw error;
      }
    }
    if (type.startsWith('admin')) return adminRequest(type, payload, timeout);
    const current = wire;
    try {
      const result = await send(current, type, payload, timeout);
      if (type === 'leaveRoom' && result.success) clearRoom();
      return result;
    } catch (error) {
      if (wire === current && current?.authenticated && type !== 'leaveRoom') {
        // A missing acknowledgement does not tell us whether the command committed.
        send(current, 'sync', { roomId: payload.roomId }, SOCKET_TIMEOUT)
          .then(result => { if (wire === current && result.success) showSnapshot(result.snapshot); })
          .catch(() => {});
      }
      throw error;
    }
  }

  return {
    get connected() { return connected; },
    get active() { return connected || Boolean(session); },
    get id() { return session?.memberId ?? null; },
    on,
    off(event, listener) {
      off(event, listener);
      for (const wrapper of listeners.get(event) ?? []) {
        if (wrapper.original === listener) off(event, wrapper);
      }
    },
    once,
    connect() {
      if (connected || session) return;
      connected = true;
      emit('connect');
    },
    disconnect() { endRoom(); },
    timeout(ms) { return { emitWithAck: (type, payload) => emitWithAck(type, payload, ms) }; },
  };
}
