// Only remove listeners owned by this store, never unrelated socket listeners.
export const initSocketHandlers = (socket, { set, get, onDisconnect }) => {
  const handlers = {
    connect: () => {
      set({ isConnected: true, isReconnecting: false, clientId: socket.id });
    },
    roomConnectionLost: () => {
      onDisconnect();
      set({ isConnected: false, isReconnecting: true });
    },
    disconnect: () => {
      onDisconnect();
      set(state => ({
        isConnected: false,
        isReconnecting: false,
        clientId: null,
        adminIsAuthenticated: false,
        adminAuthPending: false,
        adminData: null,
        room: null,
        leavingRoomId: null,
        roomExists: null,
        roomCheckId: null,
        roomCheckData: null,
        roomCheckLoading: false,
        error: state.error || (state.room || state.roomCheckLoading
          ? { message: 'Connection lost. Please rejoin the room.' } : null),
      }));
    },
    roomStateUpdated: roomData => {
      if (get().leavingRoomId === roomData.id || !socket.connected) return;
      set({ room: roomData, roomCheckId: roomData.id, roomExists: true, roomCheckLoading: false, error: null });
    },
    adminDataUpdated: adminData => {
      if (get().adminIsAuthenticated) set({ adminData });
    },
    adminError: ({ code, message }) => {
      set({
        adminAuthError: message,
        ...(code === 'UNAUTHORIZED' ? { adminIsAuthenticated: false, adminData: null } : {}),
      });
    },
    roomError: errorData => set({ error: errorData }),
    roomExpired: data => {
      if (get().room?.id !== data.roomId) return;
      get().clearRoomCheck();
      set({ room: null, error: data });
    },
    kicked: data => {
      if (data?.roomId && get().room?.id !== data.roomId) return;
      get().clearRoomCheck();
      set({ room: null, error: { message: 'You have been removed from this room.' } });
    },
  };
  for (const [event, handler] of Object.entries(handlers)) socket.on(event, handler);
  if (socket.connected) handlers.connect();
  return () => {
    for (const [event, handler] of Object.entries(handlers)) socket.off(event, handler);
  };
};
