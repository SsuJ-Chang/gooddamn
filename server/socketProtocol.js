const { logger } = require('./logger');
const { MAX_USERS } = require('./config');
const { isRoomId, isUserId, isText, isPayload, optional, validRound } = require('./security');

const normalizeName = (value, fallback = 'Guest') => {
  const name = (value || '').trim().replace(/\p{Cc}/gu, '').trim();
  return name ? Array.from(name).slice(0, 20).join('') : fallback;
};

const respond = (callback, response) => {
  if (typeof callback === 'function') callback(response);
};

function reject(socket, event, callback, message, code = 'INVALID_REQUEST') {
  const categories = {
    INVALID_REQUEST: 'invalid_request',
    FORBIDDEN: 'forbidden',
    UNAUTHORIZED: 'unauthorized',
    RATE_LIMITED: 'rate_limited',
  };
  logger.record(categories[code]);
  const response = { success: false, code, message };
  if (callback) respond(callback, response);
  else socket.emit(event.startsWith('admin') ? 'adminError' : 'roomError', response);
  return false;
}

const roomPayload = value => isPayload(value) && isRoomId(value.roomId);
const roundPayload = value => roomPayload(value) && validRound(value.roundId);
const emptyPayload = value => value === undefined || value === null;
const namePayload = value => isPayload(value) && isText(value.name) && Boolean(value.name.trim());
const createPayload = value => isPayload(value) &&
  optional(value.roomName, isText) && optional(value.userName, isText) &&
  optional(value.maxUsers, number => Number.isInteger(number) && number >= 1 && number <= MAX_USERS);
const joinPayload = value => roomPayload(value) && optional(value.userName, isText);
const kickPayload = value => roomPayload(value) && isUserId(value.targetSocketId);
const adminUserPayload = value => roomPayload(value) && isUserId(value.userId);

module.exports = { normalizeName, respond, reject, roomPayload, roundPayload, emptyPayload, namePayload, createPayload, joinPayload, kickPayload, adminUserPayload };
