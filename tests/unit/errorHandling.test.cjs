const assert = require('node:assert/strict');
const { test } = require('node:test');
process.env.CLIENT_ORIGIN = 'https://gooddamn.test';

async function testErrorHandlingAndLogs() {
  const { createLogger } = require('../../server/logger');
  const { createEventHandler } = require('../../server/eventHandler');
  const lines = [];
  const log = createLogger({ log: line => lines.push(line), error: line => lines.push(line) });
  const secret = 'do-not-log-this-secret';
  const handlers = new Map();
  const socket = { id: 'socket-secret', on: (event, handler) => handlers.set(event, handler),
    emit: () => { throw new Error('Unexpected emit'); } };
  const sessions = new Map([[socket.id, Date.now() + 1000]]);
  const onEvent = createEventHandler(sessions, log);
  onEvent(socket, 'adminAuth', () => true, () => { throw new Error(secret); });
  onEvent(socket, 'vote', () => true, async () => { throw new Error(secret); });
  for (const event of ['adminAuth', 'vote']) {
    const response = await new Promise(resolve => handlers.get(event)({ password: secret }, resolve));
    assert.deepEqual(response, { success: false, code: 'INTERNAL_ERROR', message: 'Unable to complete request.' });
  }
  assert.equal(sessions.size, 0);

  let acknowledgments = 0;
  onEvent(socket, 'vote', () => true, async (_value, ack) => {
    ack({ success: true });
    throw new Error(secret);
  });
  handlers.get('vote')({}, () => acknowledgments++);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(acknowledgments, 1);

  log.record(secret);
  for (let i = 0; i < 1000; i++) log.record('rate_limited');
  log.eventError(secret);
  log.flush();
  log.flush();
  const records = lines.map(JSON.parse);
  assert.equal(records.filter(r => r.event === 'activity_summary').length, 1);
  const summary = records.find(r => r.event === 'activity_summary');
  assert.equal(summary.counts.rate_limited, 1000);
  assert.equal(summary.counts.socket_event_error, 4);
  assert.equal(records.filter(r => r.event === 'socket_event_error').length, 3);
  assert.ok(!lines.join(' ').includes(secret));
  assert.ok(!lines.join(' ').includes(socket.id));
}

test('error boundary, single acknowledgment and safe logging', testErrorHandlingAndLogs);
