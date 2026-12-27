const statusByCode = {
  INVALID_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, BANNED: 403,
  ROOM_NOT_FOUND: 404, USER_NOT_FOUND: 404, NOT_FOUND: 404, CONFLICT: 409,
  ROOM_FULL: 409, ROOM_LIMIT: 409, RATE_LIMITED: 429, INTERNAL_ERROR: 500,
  UNAVAILABLE: 503, ADMIN_PARTIAL: 503,
};

export function json(result, status = result.success ? 200 : statusByCode[result.code] ?? 400, headers = {}) {
  return Response.json(result, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

export function allowOrigin(request, url, env, required = true) {
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  if ((required || origin !== null) && origin !== url.origin) return false;
  if (site === 'cross-site' || site === 'same-site') return false;

  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !loopback) return false;
  const allowed = env.CLIENT_ORIGIN?.split(',').map(value => value.trim()).filter(Boolean) ?? [];
  if (!allowed.length) return loopback;
  return allowed.includes(url.origin);
}

export function clientAddress(request) {
  // Only Cloudflare's own client IP header is used at the public Worker.
  const value = request.headers.get('CF-Connecting-IP')?.trim();
  if (!value || value.length > 45) return 'unknown';
  try {
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) return new URL(`http://${value}`).hostname;
    if (value.includes(':') && /^[0-9a-f:.]+$/i.test(value)) return new URL(`http://[${value}]`).hostname;
  } catch {
    // Invalid addresses share a bounded bucket.
  }
  return 'unknown';
}

export function recordEvent(event, counts = {}) {
  console.info(JSON.stringify({ event, ...counts }));
}

export function reserveWindow(storage, key, address, limit, durationMs, units = 1, now = Date.now()) {
  const expiresAt = (Math.floor(now / durationMs) + 1) * durationMs;
  const record = storage.get(key);
  const counts = record?.expiresAt === expiresAt ? record.counts : new Map();
  if (counts.size >= 5000 && !counts.has(address)) return { units: 0, expiresAt };
  const used = counts.get(address) ?? 0;
  const granted = Math.min(limit - used, units);
  if (granted > 0) {
    counts.set(address, used + granted);
    storage.put(key, { counts, expiresAt });
  }
  return { units: granted, expiresAt };
}
