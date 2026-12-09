import { socket } from '../lib/socket';

/**
 * Socket 事件處理中心
 */
export const initSocketHandlers = (storeActions) => {
  const { set, get } = storeActions;

  socket.on('connect', () => {
    const { name } = get();
    console.log('[Socket] Connected. ID:', socket.id);
    set({ isConnected: true, clientId: socket.id });
    if (name) socket.emit('register', { name });
  });

  socket.on('disconnect', () => {
    set(state => ({
      isConnected: false,
      clientId: null,
      adminIsAuthenticated: false,
      adminData: null,
      room: null,
      leavingRoomId: null,
      roomExists: null,
      roomCheckId: null,
      roomCheckData: null,
      roomCheckLoading: false,
      error: state.error || (state.room ? { message: 'Connection lost. Please rejoin the room.' } : null),
    }));
  });

  socket.on('roomStateUpdated', (roomData) => {
    if (get().leavingRoomId === roomData.id) return;
    console.log('[Socket] roomStateUpdated:', roomData?.id);
    set({ room: roomData, roomCheckId: roomData.id, roomExists: true, roomCheckLoading: false, error: null });
  });

  socket.on('roomCheckResult', ({ roomId, exists, roomData }) => {
    if (get().roomCheckId !== roomId) return;
    set({ 
      roomExists: exists, 
      roomCheckLoading: false,
      roomCheckData: roomData || null
    });
  });

  socket.on('adminDataUpdated', (adminData) => {
    if (get().adminIsAuthenticated) set({ adminData });
  });

  socket.on('adminAuthResult', ({ success, locked, attempts, maxAttempts, message }) => {
    const authError = locked
      ? '密碼輸入錯誤已達上限，請稍後再試'
      : `密碼已輸入錯誤 ${attempts || 0} 次`;

    set({
      adminIsAuthenticated: success,
      ...(success ? {} : { adminData: null }),
      adminAuthError: success ? null : (message || authError),
      adminAuthAttempts: success ? 0 : (attempts || 0),
      adminAuthMaxAttempts: maxAttempts || null,
    });
    if (success) get().fetchAdminData();
  });

  socket.on('adminError', ({ code, message }) => {
    set({
      adminAuthError: message,
      ...(code === 'UNAUTHORIZED' ? { adminIsAuthenticated: false, adminData: null } : {}),
    });
  });

  socket.on('roomError', (errorData) => {
    console.log('[Socket] roomError:', errorData);
    set({ error: errorData });
  });

  socket.on('roomExpired', (data) => {
    if (get().room?.id === data.roomId) set({ room: null, error: data });
  });

  socket.on('kicked', () => {
    console.log('[Socket] Kicked from room');
    set({ 
      room: null, 
      roomExists: null,
      error: { message: 'You have been removed from this room.' }
    });
  });
};
