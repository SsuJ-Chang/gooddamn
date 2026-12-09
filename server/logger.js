// Only fixed, low-cardinality categories are recorded. Never pass payloads,
// room IDs, IP addresses, credentials, or raw exception messages to logs.
const CATEGORIES = new Set([
  'invalid_request', 'forbidden', 'unauthorized', 'rate_limited',
  'connection_rejected', 'origin_rejected', 'handshake_limited',
  'admin_auth_success', 'admin_auth_failure', 'admin_auth_locked',
  'room_created', 'room_closed', 'room_expired', 'room_empty',
  'room_admin_closed', 'room_reset',
  'socket_event_error', 'socket_error', 'disconnect_error',
]);
const ERRORS = new Set(['socket_error', 'disconnect_error']);
const SOCKET_EVENTS = new Set([
  'register', 'checkRoom', 'createRoom', 'joinRoom', 'leaveRoom', 'kickUser',
  'vote', 'showVotes', 'resetVotes', 'adminAuth', 'adminLogout', 'adminGetData',
  'adminDeleteRoom', 'adminDeleteUser', 'adminNuke',
]);

function createLogger(output = console) {
  const counts = new Map();
  const failedEvents = new Set();

  function write(level, event, fields = {}) {
    const line = JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...fields });
    if (level === 'error') output.error(line);
    else output.log(line);
  }

  function record(category) {
    if (!CATEGORIES.has(category)) return;
    const count = counts.get(category) || 0;
    counts.set(category, Math.min(count + 1, Number.MAX_SAFE_INTEGER));
    // Immediately surface the first internal failure; aggregate repeated failures.
    if (!count && ERRORS.has(category)) write('error', category);
  }

  function eventError(event) {
    const operation = SOCKET_EVENTS.has(event) ? event : 'unknown';
    record('socket_event_error');
    if (!failedEvents.has(operation)) {
      failedEvents.add(operation);
      write('error', 'socket_event_error', { operation });
    }
  }

  function flush() {
    if (!counts.size) return;
    const snapshot = Object.fromEntries(counts);
    counts.clear();
    failedEvents.clear();
    write('info', 'activity_summary', { counts: snapshot });
  }

  function started(port) {
    write('info', 'server_started', { port, message: 'SERVER RUNNING ON PORT ' + port });
  }

  function configValid() {
    write('info', 'config_valid', { message: 'Server configuration valid.' });
  }

  return { record, eventError, flush, started, configValid };
}

const logger = createLogger();
module.exports = { createLogger, logger };
