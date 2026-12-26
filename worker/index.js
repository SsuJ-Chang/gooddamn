import roomValidation from '../server/domain/roomValidation.js';
import { failure, invalidRequest, readBody, registryStub } from './roomProtocol.js';
import { allowOrigin, clientAddress, json, recordEvent } from './access.js';
import { routeAdmin } from './adminRoutes.js';

export { RoomDurableObject } from './RoomDurableObject.js';
export { RoomRegistryDurableObject } from './RoomRegistryDurableObject.js';

function methodNotAllowed(allow) {
  return json(failure('METHOD_NOT_ALLOWED', 'Method not allowed.'), 405, { Allow: allow });
}

async function routeRooms(request, url, env) {
  const { pathname } = url;
  const address = clientAddress(request);
  if (pathname === '/api/rooms') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    if (!allowOrigin(request, url, env)) return json(failure('FORBIDDEN', 'Origin not allowed.'));
    const body = await readBody(request);
    if (!roomValidation.createPayload(body) || !roomValidation.isRoomId(body.operationId) ||
        !body.userName?.trim()) return json(invalidRequest());
    const result = await registryStub(env).create(body, address);
    return json(result);
  }

  const match = /^\/api\/rooms\/([^/]+)(\/members)?$/.exec(pathname);
  if (!match) return json(failure('NOT_FOUND', 'Not found.'), 404);
  const [, roomId, members] = match;
  if (!roomValidation.isRoomId(roomId)) {
    return request.method === 'GET' && !members
      ? json({ success: true, roomId, exists: false })
      : json(invalidRequest());
  }
  const room = env.ROOMS.getByName(roomId);
  if (!members) {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    const roomData = await room.summary();
    return json({ success: true, roomId, exists: Boolean(roomData), roomData });
  }

  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (!allowOrigin(request, url, env)) return json(failure('FORBIDDEN', 'Origin not allowed.'));
  const body = await readBody(request);
  if (!roomValidation.namePayload({ name: body?.userName }) || !roomValidation.isRoomId(body.operationId)) {
    return json(invalidRequest());
  }
  return json(await room.join(body, address));
}

async function upgradeRoom(request, env, roomId) {
  const registry = registryStub(env);
  const address = clientAddress(request);
  const lease = await registry.reserveSocket(roomId, address);
  if (!lease.success) return json(lease);
  let upgraded = false;
  try {
    const headers = new Headers(request.headers);
    headers.set('X-Gooddamn-Lease', lease.id);
    headers.set('X-Gooddamn-Address', address);
    headers.set('X-Gooddamn-Lease-Expires', String(lease.expiresAt));
    const response = await env.ROOMS.getByName(roomId).fetch(new Request(request, { headers }));
    upgraded = response.status === 101;
    return response;
  } finally {
    if (!upgraded) await registry.releaseSocket(lease.id).catch(() => recordEvent('socket_lease_release_failed'));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/health') {
      const headers = { 'Cache-Control': 'no-store' };
      if (request.method === 'GET') {
        return Response.json({ status: 'ok' }, { headers });
      }
      if (request.method === 'HEAD') {
        return new Response(null, {
          headers: { ...headers, 'Content-Type': 'application/json' },
        });
      }
      return Response.json({ error: 'Method not allowed' }, {
        status: 405,
        headers: { ...headers, Allow: 'GET, HEAD' },
      });
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      try {
        if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) return await routeAdmin(request, url, env);
        return await routeRooms(request, url, env);
      } catch {
        recordEvent('api_request_failed');
        return json(failure('INTERNAL_ERROR', 'Room operation failed. Please try again.'));
      }
    }

    if (pathname === '/ws' || pathname.startsWith('/ws/')) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return Response.json({ error: 'WebSocket upgrade required' }, {
          status: 426,
          headers: { Upgrade: 'websocket' },
        });
      }
      const roomId = pathname.slice('/ws/'.length);
      if (!roomValidation.isRoomId(roomId)) {
        return json(failure('INVALID_REQUEST', 'Invalid room ID.'));
      }
      if (!allowOrigin(request, url, env)) return json(failure('FORBIDDEN', 'Origin not allowed.'));
      try {
        return await upgradeRoom(request, env, roomId);
      } catch {
        recordEvent('socket_upgrade_failed');
        return json(failure('UNAVAILABLE', 'Room connection is temporarily unavailable.'));
      }
    }

    return env.ASSETS.fetch(request);
  },
};
