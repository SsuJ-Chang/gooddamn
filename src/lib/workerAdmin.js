const base = '/api/admin';
const roomPath = roomId => `${base}/rooms/${encodeURIComponent(roomId)}`;
const routes = {
  adminAuth: () => ['POST', `${base}/session`],
  adminLogout: () => ['DELETE', `${base}/session`],
  adminGetData: () => ['GET', `${base}/rooms`],
  adminDeleteRoom: ({ roomId }) => ['DELETE', roomPath(roomId)],
  adminDeleteUser: ({ roomId, userId }) => ['DELETE', `${roomPath(roomId)}/members/${encodeURIComponent(userId)}`],
  adminNuke: () => ['DELETE', `${base}/rooms`],
};

export function createWorkerAdmin() {
  let login;
  let logout;

  async function request(event, payload, timeout) {
    const route = Object.hasOwn(routes, event) ? routes[event] : null;
    if (!route) return { success: false, code: 'INVALID_REQUEST', message: 'Unknown administrator action.' };
    const [method, path] = route(payload);
    const signal = AbortSignal.timeout(timeout);
    const options = { method, signal, cache: 'no-store', credentials: 'same-origin' };
    if (event === 'adminLogout') {
      login?.abort();
      if (!logout) {
        logout = fetch(path, { ...options, keepalive: true }).then(response => response.json())
          .finally(() => { logout = undefined; });
      }
      return logout;
    }

    if (event !== 'adminAuth') return (await fetch(path, options)).json();

    login?.abort();
    const current = new AbortController();
    login = current;
    try {
      if (logout) await logout;
      return (await fetch(path, {
        ...options,
        signal: AbortSignal.any([signal, current.signal]),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: payload.password }),
      })).json();
    } finally {
      if (login === current) login = undefined;
    }
  }

  return request;
}
