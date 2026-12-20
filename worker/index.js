import { DurableObject } from 'cloudflare:workers';
import roomValidation from '../server/domain/roomValidation.js';

// The bindings are ready for the room and registry implementations.
export class RoomDurableObject extends DurableObject {}
export class RoomRegistryDurableObject extends DurableObject {}

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);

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
      return Response.json({ error: 'Not found' }, { status: 404 });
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
        return Response.json({ error: 'Invalid room ID' }, { status: 400 });
      }
      return Response.json({ error: 'Room WebSocket is not implemented yet' }, { status: 501 });
    }

    return env.ASSETS.fetch(request);
  },
};
