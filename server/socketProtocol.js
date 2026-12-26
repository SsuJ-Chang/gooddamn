const { logger } = require('./logger');
const {
  normalizeName, roomPayload, roundPayload, emptyPayload, namePayload,
  createPayload, joinPayload, kickPayload, adminUserPayload,
} = require('./domain/roomValidation');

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

module.exports = { normalizeName, respond, reject, roomPayload, roundPayload, emptyPayload, namePayload, createPayload, joinPayload, kickPayload, adminUserPayload };
