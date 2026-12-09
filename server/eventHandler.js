const { logger } = require('./logger');
const { reject } = require('./socketProtocol');

function createEventHandler(adminSessions, log = logger) {
  // Validate untrusted arguments before touching room state. Each registered
  // event shares the same error boundary.
  return function onEvent(socket, event, validator, handler) {
    socket.on(event, (...args) => {
      const ack = typeof args.at(-1) === 'function' ? args.pop() : null;
      let acknowledged = false;
      const callback = ack ? response => {
        if (acknowledged) return;
        acknowledged = true;
        ack(response);
      } : null;
      // Older clients sent an explicit undefined callback, serialized as null.
      if (args.length === 2 && args[1] === null) args.pop();
      const fail = () => {
        log.eventError(event);
        reject(socket, event, callback, 'Unable to complete request.', 'INTERNAL_ERROR');
      };
      try {
        if (event === 'adminAuth') adminSessions.delete(socket.id);
        if (args.length > 1 || !validator(args[0])) {
          reject(socket, event, callback, 'Invalid request.');
          return;
        }
        // Catch both synchronous exceptions and future asynchronous handlers.
        Promise.resolve(handler(args[0], callback)).catch(fail);
      } catch {
        fail();
      }
    });
  };
}

module.exports = { createEventHandler };
