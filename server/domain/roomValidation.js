const { validate: validateUuid, version: uuidVersion } = require('uuid');
const { MAX_USERS } = require('./roomRules');

const isRoomId = value => typeof value === 'string' && validateUuid(value) && uuidVersion(value) === 4;
const isUserId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const isText = (value, limit = 200) => typeof value === 'string' && value.length <= limit;
const isPayload = value => value !== null && typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype;
const optional = (value, validator) => value === undefined || validator(value);
const validRound = value => Number.isSafeInteger(value) && value > 0;

const normalizeName = (value, fallback = 'Guest') => {
  const name = (value || '').trim().replace(/\p{Cc}/gu, '').trim();
  return name ? Array.from(name).slice(0, 20).join('') : fallback;
};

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

module.exports = {
  isRoomId, isUserId, isText, isPayload, optional, validRound, normalizeName,
  roomPayload, roundPayload, emptyPayload, namePayload, createPayload, joinPayload, kickPayload, adminUserPayload,
};
