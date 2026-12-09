const { fibonacci } = require('./votingPatterns');
require('dotenv').config();

const parsePositiveInt = (value, fallback) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};
const PORT = parsePositiveInt(process.env.PORT, 3001);
const MAX_ROOMS = 30;
const MAX_USERS = 10;
const MAX_CONNECTIONS = 500;
const MAX_CONNECTIONS_PER_IP = 50;
const ROOM_DURATION_MS = 2 * 60 * 60 * 1000;
const BAN_DURATION_MS = 60 * 1000;
const ADMIN_SESSION_MS = 30 * 60 * 1000;
const ADMIN_AUTH_MAX_ATTEMPTS = parsePositiveInt(process.env.ADMIN_AUTH_MAX_ATTEMPTS, 5);
const ADMIN_AUTH_COOLDOWN_MS = parsePositiveInt(process.env.ADMIN_AUTH_COOLDOWN_MS, 300000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const VOTING_VALUES = Object.freeze([...fibonacci]);

const allowedOrigins = (process.env.CLIENT_ORIGIN || '').split(',').map(origin => origin.trim())
  .filter(Boolean).map(origin => {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('CLIENT_ORIGIN must use http or https.');
    }
    return url.origin;
  });
if (process.env.NODE_ENV === 'production' && !allowedOrigins.length) {
  throw new Error('CLIENT_ORIGIN must be configured in production.');
}

// Same-origin polling requests and non-browser clients may not send Origin.
// Origin validation is not a substitute for authorization.
const isAllowedOrigin = origin => !origin || !allowedOrigins.length || allowedOrigins.includes(origin);

module.exports = { PORT, MAX_ROOMS, MAX_USERS, MAX_CONNECTIONS, MAX_CONNECTIONS_PER_IP, ROOM_DURATION_MS, BAN_DURATION_MS, ADMIN_SESSION_MS, ADMIN_AUTH_MAX_ATTEMPTS, ADMIN_AUTH_COOLDOWN_MS, ADMIN_PASSWORD, TRUST_PROXY, VOTING_VALUES, isAllowedOrigin };
