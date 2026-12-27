import validation from '../server/domain/roomValidation.js';
import { allowOrigin, clientAddress, json } from './access.js';
import { sessionMaxAge, unauthorized } from './adminSessions.js';
import { failure, invalidRequest, readBody, registryStub } from './roomProtocol.js';

const SESSION_COOKIE = '__Host-gooddamn-admin';

function getSessionToken(request) {
  const cookies = request.headers.get('Cookie')?.split(';') ?? [];
  for (const header of cookies) {
    const cookie = header.trim();
    if (cookie.startsWith(`${SESSION_COOKIE}=`)) {
      const token = cookie.slice(SESSION_COOKIE.length + 1);
      return validation.isRoomId(token) ? token : undefined;
    }
  }
}

function sessionCookie(token, maxAge) {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;
}

function methodNotAllowed(allow) {
  return json(failure('METHOD_NOT_ALLOWED', 'Method not allowed.'), 405, { Allow: allow });
}

export async function routeAdmin(request, url, env) {
  const { pathname } = url;
  const { method } = request;
  if (!allowOrigin(request, url, env, method !== 'GET')) return json(failure('FORBIDDEN', 'Origin not allowed.'));

  const registry = registryStub(env);
  const token = getSessionToken(request);
  if (pathname === '/api/admin/session') {
    if (method === 'DELETE') {
      if (token) await registry.adminLogout(token);
      return json({ success: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
    }
    if (method !== 'POST') return methodNotAllowed('POST, DELETE');
    const body = await readBody(request);
    if (!validation.isPayload(body) || !validation.isText(body.password, 1024) || !body.password.length) {
      return json(invalidRequest());
    }
    const result = await registry.adminLogin(body.password, clientAddress(request), token);
    if (!result.success) {
      if (result.code) return json(result);
      const headers = result.locked ? { 'Retry-After': String(Math.ceil(result.retryAfterMs / 1000)) } : {};
      return json(result, result.locked ? 429 : 401, headers);
    }
    return json({ success: true, maxAttempts: result.maxAttempts }, 200, {
      'Set-Cookie': sessionCookie(result.token, sessionMaxAge),
    });
  }

  if (!token) return json(unauthorized());
  if (pathname === '/api/admin/rooms') {
    if (method === 'GET') return json(await registry.adminList(token));
    if (method === 'DELETE') return json(await registry.adminClear(token));
    return methodNotAllowed('GET, DELETE');
  }

  const match = /^\/api\/admin\/rooms\/([^/]+)(?:\/members\/([^/]+))?$/.exec(pathname);
  if (!match) return json(failure('NOT_FOUND', 'Not found.'));
  if (method !== 'DELETE') return methodNotAllowed('DELETE');
  const [, roomId, memberId] = match;
  if (!validation.isRoomId(roomId) || (memberId && !validation.isUserId(memberId))) return json(invalidRequest());
  return json(memberId
    ? await registry.adminDeleteUser(token, roomId, memberId)
    : await registry.adminDeleteRoom(token, roomId));
}
