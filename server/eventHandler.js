const { reject } = require('./socketProtocol');

function createEventHandler(adminSessions) {
  // Validate untrusted arguments before touching room state. Each registered
  // event shares the same error boundary.
  return function onEvent(socket, event, validator, handler) {
    socket.on(event, (...args) => {
      const callback = typeof args.at(-1) === 'function' ? args.pop() : null;
      // Older clients sent an explicit undefined callback, serialized as null.
      if (args.length === 2 && args[1] === null) args.pop();
      try {
        if (event === 'adminAuth') adminSessions.delete(socket.id);
        if (args.length > 1 || !validator(args[0])) {
          reject(socket, event, callback, 'Invalid request.');
          return;
        }
        handler(args[0], callback);
      } catch (error) {
        // Never log untrusted payloads (especially administrator credentials).
        console.error(`[Socket] ${event} failed: ${error.name}`);
        reject(socket, event, callback, 'Unable to complete request.', 'INTERNAL_ERROR');
      }
    });
  };
}

module.exports = { createEventHandler };
