// One connection waiter per socket; acknowledgments are never retried automatically.
export function createSocketRequest(socket, timeoutMs = 5000) {
  let pending;
  let cancelWait;
  let generation = 0;

  function waitForConnection() {
    if (socket.connected) return Promise.resolve();
    if (pending) return pending;
    pending = new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        socket.off('connect', connected);
        pending = undefined;
        cancelWait = undefined;
        if (error) reject(error);
        else resolve();
      };
      const connected = () => finish();
      const timer = setTimeout(() => finish(new Error('Connection timed out. Please try again.')), timeoutMs);
      cancelWait = () => finish(new Error('Connection lost. Please try again.'));
      socket.once('connect', connected);
    });
    return pending;
  }

  function cancel() {
    generation++;
    cancelWait?.();
  }

  async function send(event, payload) {
    const start = Date.now();
    const current = generation;
    await waitForConnection();
    if (!socket.connected || current !== generation) throw new Error('Connection lost. Please try again.');
    const remaining = timeoutMs - (Date.now() - start);
    if (remaining <= 0) throw new Error('Connection timed out. Please try again.');
    let response;
    try {
      response = await socket.timeout(remaining).emitWithAck(event, payload);
    } catch {
      const error = new Error(current !== generation || !socket.connected
        ? 'Connection lost. Please try again.' : 'Operation timed out. Please try again.');
      error.code = current !== generation || !socket.connected ? 'CONNECTION_LOST' : 'ACK_TIMEOUT';
      throw error;
    }
    if (current !== generation || !socket.connected) throw new Error('Connection lost. Please try again.');
    if (!response?.success && (event !== 'adminAuth' || response?.code || typeof response?.success !== 'boolean')) {
      const error = new Error(response?.message || 'Operation failed. Please try again.');
      error.code = response?.code;
      throw error;
    }
    return response;
  }

  return { send, cancel };
}
