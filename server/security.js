const { isIP } = require('node:net');
const { validate: validateUuid, version: uuidVersion } = require('uuid');

const isRoomId = value => typeof value === 'string' &&
  validateUuid(value) && uuidVersion(value) === 4;
const isUserId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const isText = (value, limit = 200) => typeof value === 'string' && value.length <= limit;
const isPayload = value => value !== null && typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype;
const optional = (value, validator) => value === undefined || validator(value);
const validRound = value => Number.isSafeInteger(value) && value > 0;

function normalizeAddress(value) {
  if (typeof value !== 'string') return null;
  const address = value.trim().replace(/^::ffff:/i, '');
  return isIP(address) ? address : null;
}

function getClientAddress(request, trustProxy = false) {
  const direct = normalizeAddress(request.socket?.remoteAddress) || 'unknown';
  if (!trustProxy) return direct;

  // Only enable behind a controlled reverse proxy. Its last forwarded hop
  // must be the verified client address, never a client-supplied first hop.
  const forwarded = request.headers?.['x-forwarded-for'];
  if (typeof forwarded !== 'string') return direct;
  return normalizeAddress(forwarded.split(',').at(-1)) || direct;
}

class RateLimiter {
  constructor(maxKeys = 5000) {
    this.entries = new Map();
    this.maxKeys = maxKeys;
  }

  allow(key, limit, windowMs, now = Date.now()) {
    let entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= now) {
      if (!entry && this.entries.size >= this.maxKeys) {
        this.cleanup(now);
        if (this.entries.size >= this.maxKeys) return false;
      }
      entry = { count: 0, expiresAt: now + windowMs };
      this.entries.set(key, entry);
    }
    if (entry.count >= limit) return false;
    entry.count++;
    return true;
  }

  cleanup(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }

  delete(key) {
    this.entries.delete(key);
  }
}

module.exports = {
  isRoomId, isUserId, isText, isPayload, optional, validRound,
  getClientAddress, RateLimiter,
};
