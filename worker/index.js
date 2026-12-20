import roomValidation from '../server/domain/roomValidation.js';
import { failure, invalidRequest, readBody, registryStub } from './roomProtocol.js';

export { RoomDurableObject } from './RoomDurableObject.js';
export { RoomRegistryDurableObject } from './RoomRegistryDurableObject.js';

const statusByCode = {
  INVALID_REQUEST: 400, FORBIDDEN: 403, BANNED: 403, ROOM_NOT_FOUND: 404,
  CONFLICT: 409, ROOM_FULL: 409, ROOM_LIMIT: 409, RATE_LIMITED: 429, INTERNAL_ERROR: 500,
};

function json(result, status = result.success ? 200 : statusByCode[result.code] ?? 400, headers = {}) {
  return Response.json(result, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function methodNotAllowed(allow) {
  return json(failure('METHOD_NOT_ALLOWED', 'Method not allowed.'), 405, { Allow: allow });
}

async function routeRooms(request, url, env) {
  const { pathname } = url;
  const address = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (pathname === '/api/rooms') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    if (request.headers.get('Origin') !== url.origin) return json(failure('FORBIDDEN', 'Origin not allowed.'));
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
  if (request.headers.get('Origin') !== url.origin) return json(failure('FORBIDDEN', 'Origin not allowed.'));
  const body = await readBody(request);
  if (!roomValidation.namePayload({ name: body?.userName }) || !roomValidation.isRoomId(body.operationId)) {
    return json(invalidRequest());
  }
  return json(await room.join(body, address));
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
        return await routeRooms(request, url, env);
      } catch {
        console.error('Room API request failed');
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
      if (request.headers.get('Origin') !== url.origin) return json(failure('FORBIDDEN', 'Origin not allowed.'));
      return env.ROOMS.getByName(roomId).fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
};
