import validation from '../server/domain/roomValidation.js';
import { failure } from './roomProtocol.js';
import { recordEvent } from './access.js';

const SESSION_MS = 30 * 60_000;
const COOLDOWN_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
const MAX_TRACKED = 5000;
const SESSION_PREFIX = 'admin-session:';
export const sessionMaxAge = SESSION_MS / 1000;
export const unauthorized = () => failure('UNAUTHORIZED', 'Administrator authentication required.');

export function endAdminSession(storage, token) {
  if (validation.isRoomId(token)) storage.delete(SESSION_PREFIX + token);
}

export function hasAdminSession(storage, token, now = Date.now()) {
  if (!validation.isRoomId(token)) return false;
  const expiresAt = storage.get(SESSION_PREFIX + token);
  if (expiresAt > now) return true;
  if (expiresAt !== undefined) endAdminSession(storage, token);
  return false;
}

async function passwordMatches(candidate, secret) {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([candidate, secret].map(value =>
    crypto.subtle.digest('SHA-256', encoder.encode(value))));
  return crypto.subtle.timingSafeEqual(left, right);
}

export async function loginAdmin(storage, secret, password, address, previousToken) {
  if (!secret) return failure('UNAVAILABLE', 'Administrator login is unavailable.');
  const matches = await passwordMatches(password, secret);
  // No awaits between checking the shared lockout and updating it.
  const now = Date.now();
  const failures = storage.get('adminFailures') ?? new Map();
  for (const [key, state] of failures) if (state.expiresAt <= now) failures.delete(key);
  const prior = failures.get(address);
  if (prior?.attempts >= MAX_ATTEMPTS) {
    recordEvent('admin_auth_locked');
    return { success: false, locked: true, attempts: prior.attempts, maxAttempts: MAX_ATTEMPTS, retryAfterMs: prior.expiresAt - now };
  }
  if (!matches) {
    if (!prior && failures.size >= MAX_TRACKED) return failure('RATE_LIMITED', 'Too many authentication attempts. Try again later.');
    const attempts = (prior?.attempts ?? 0) + 1;
    const locked = attempts >= MAX_ATTEMPTS;
    failures.set(address, { attempts, expiresAt: now + COOLDOWN_MS });
    storage.put('adminFailures', failures);
    recordEvent(locked ? 'admin_auth_locked' : 'admin_auth_failure');
    return { success: false, locked, attempts, maxAttempts: MAX_ATTEMPTS, retryAfterMs: locked ? COOLDOWN_MS : 0 };
  }

  failures.delete(address);
  storage.put('adminFailures', failures);
  endAdminSession(storage, previousToken);
  let active = 0;
  for (const [key, expiry] of storage.list({ prefix: SESSION_PREFIX })) {
    if (expiry <= now) storage.delete(key);
    else active++;
  }
  if (active >= MAX_TRACKED) return failure('RATE_LIMITED', 'Too many administrator sessions.');
  const token = crypto.randomUUID();
  storage.put(SESSION_PREFIX + token, now + SESSION_MS);
  recordEvent('admin_auth_success');
  return { success: true, token, maxAttempts: MAX_ATTEMPTS };
}
