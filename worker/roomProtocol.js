import validation from '../server/domain/roomValidation.js';

export const PROTOCOL_VERSION = 1;
export const AUTH_TIMEOUT_MS = 10_000;
const MAX_MESSAGE_BYTES = 16 * 1024;

export const failure = (code, message) => ({ success: false, code, message });
export const missingRoom = () => failure('ROOM_NOT_FOUND', 'Room not found or expired.');
export const invalidRequest = () => failure('INVALID_REQUEST', 'Invalid request.');

export function readCommand(message) {
  if (typeof message !== 'string' || new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES) return null;
  try {
    const value = JSON.parse(message);
    return validation.isPayload(value) && value.version === PROTOCOL_VERSION &&
      validation.isRoomId(value.requestId) && validation.isText(value.type, 30) &&
      validation.isPayload(value.payload) ? value : null;
  } catch {
    return null;
  }
}

export async function readBody(request) {
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      size += value.byteLength;
      if (size > MAX_MESSAGE_BYTES) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function registryStub(env) {
  return env.ROOM_REGISTRY.getByName('rooms');
}
