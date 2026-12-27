import { create } from 'zustand';
import { initSocketHandlers } from './socketHandlers.js';
import { createSocketRequest } from '../lib/socketRequest.js';

export function createClientStore(socket, timeoutMs = 5000) {
  const request = createSocketRequest(socket, timeoutMs);
  let disposeHandlers;
  let checkGeneration = 0;
  let authGeneration = 0;
  let pendingRoomCheck;
  let pendingRoomAction;
  let pendingAdminFetch;
  function performAdminAction(event, payload) {
    if (!store.getState().adminIsAuthenticated) return;
    const generation = authGeneration;
    return store.getState().emitWhenConnected(event, payload).then(() => {
      if (generation === authGeneration) store.getState().fetchAdminData();
    }).catch(error => {
      if (generation !== authGeneration) return;
      store.setState({
        adminAuthError: error.message,
        ...(error.code === 'UNAUTHORIZED' ? { adminIsAuthenticated: false, adminData: null } : {}),
      });
      if (error.code === 'ADMIN_PARTIAL') store.getState().fetchAdminData();
    });
  }
  const store = create((set, get) => ({
    isConnected: false,
    isReconnecting: false,
    isSocketInitialized: false,
    name: null,
    room: null,
    leavingRoomId: null,
    clientId: null,
    error: null,
    roomExists: null,
    roomCheckLoading: false,
    roomCheckId: null,
    roomCheckData: null,
    adminData: null,
    adminIsAuthenticated: false,
    adminAuthPending: false,
    adminAuthError: null,
    adminAuthAttempts: 0,
    adminAuthMaxAttempts: null,

    // ACTIONS
    connect: () => {
      if (!get().isSocketInitialized) {
        disposeHandlers = initSocketHandlers(socket, { set, get, onDisconnect: () => {
          request.cancel();
          checkGeneration++;
          authGeneration++;
          pendingRoomCheck = undefined;
          pendingAdminFetch = undefined;
        } });
        set({ isSocketInitialized: true });
      }
      if (!socket.connected && !socket.active) socket.connect();
    },

    emitWhenConnected: async (event, payload, callback) => {
      const connectionOnly = ['vote', 'showVotes', 'resetVotes', 'kickUser', 'leaveRoom', 'adminGetData', 'adminDeleteRoom', 'adminDeleteUser', 'adminNuke', 'adminLogout'];
      if (connectionOnly.includes(event) && !socket.connected) throw new Error('Connection lost. Please try again.');
      get().connect();
      const response = await request.send(event, payload);
      if (callback) callback(response);
      return response;
    },

    setName: (name) => {
      set({ name });
      get().emitWhenConnected('register', { name }).catch((error) => {
        set({ error: { message: error.message } });
      });
    },

    createRoom: (roomName) => {
      if (pendingRoomAction) return pendingRoomAction;
      if (get().leavingRoomId) return set({ error: { message: 'Please wait until you have left the previous room.' } });
      const userName = get().name;
      pendingRoomAction = get().emitWhenConnected('createRoom', { roomName, maxUsers: 10, userName })
        .catch(error => {
          // The server may have joined us even if the ack was lost. Do not retry
          // a mutation with an unknown outcome; disconnect to release membership.
          if (error.code === 'ACK_TIMEOUT') socket.disconnect();
          set({ error: { message: error.message } });
        })
        .finally(() => { pendingRoomAction = undefined; });
      return pendingRoomAction;
    },

    joinRoom: (roomId) => {
      if (!roomId) return;
      if (pendingRoomAction) return pendingRoomAction;
      if (get().leavingRoomId) return set({ error: { message: 'Please wait until you have left the previous room.' } });
      const userName = get().name;
      pendingRoomAction = get().emitWhenConnected('joinRoom', { roomId, userName })
        .catch(error => {
          // The server may have joined us even if the ack was lost. Do not retry
          // a mutation with an unknown outcome; disconnect to release membership.
          if (error.code === 'ACK_TIMEOUT') socket.disconnect();
          set({ error: { message: error.message } });
        })
        .finally(() => { pendingRoomAction = undefined; });
      return pendingRoomAction;
    },

    leaveRoom: async () => {
      const { room } = get();
      if (room) {
        get().clearRoomCheck();
        set({ room: null, leavingRoomId: room.id, roomExists: null, roomCheckId: null, roomCheckData: null, roomCheckLoading: false });
        try {
          if (socket.connected) await get().emitWhenConnected('leaveRoom', { roomId: room.id });
          else if (get().isReconnecting) socket.disconnect();
        } catch (error) {
          // If the server did not acknowledge leaving, end the connection so
          // its disconnect handler can safely remove the previous membership.
          if (error.code !== 'FORBIDDEN') socket.disconnect();
        } finally {
          if (get().leavingRoomId === room.id) set({ leavingRoomId: null });
        }
      }
    },

    vote: (value) => {
      const { room } = get();
      if (room) {
        get().emitWhenConnected('vote', { roomId: room.id, roundId: room.roundId, vote: value }).catch((error) => {
          set({ error: { message: error.message } });
        });
      }
    },

    showVotes: () => {
      const { room } = get();
      if (room) {
        get().emitWhenConnected('showVotes', { roomId: room.id, roundId: room.roundId }).catch((error) => {
          set({ error: { message: error.message } });
        });
      }
    },

    resetVotes: () => {
      const { room } = get();
      if (room) {
        get().emitWhenConnected('resetVotes', { roomId: room.id, roundId: room.roundId }).catch((error) => {
          set({ error: { message: error.message } });
        });
      }
    },

    checkRoom: (roomId) => {
      if (pendingRoomCheck && get().roomCheckId === roomId) return pendingRoomCheck;
      const generation = ++checkGeneration;
      set({ roomCheckId: roomId, roomCheckLoading: true, roomExists: null, roomCheckData: null });
      pendingRoomCheck = get().emitWhenConnected('checkRoom', { roomId }).then(response => {
        if (generation !== checkGeneration || get().roomCheckId !== roomId) return;
        set({ roomExists: response.exists, roomCheckLoading: false, roomCheckData: response.roomData || null });
      }).catch(error => {
        if (generation !== checkGeneration || get().roomCheckId !== roomId) return;
        set({ roomCheckLoading: false, error: { message: error.message } });
      }).finally(() => {
        if (generation === checkGeneration) pendingRoomCheck = undefined;
      });
      return pendingRoomCheck;
    },

    clearRoomCheck: () => {
      checkGeneration++;
      pendingRoomCheck = undefined;
      set({ roomCheckId: null, roomExists: null, roomCheckLoading: false, roomCheckData: null });
    },

    clearError: () => {
      set({ error: null });
    },

    kickUser: (targetSocketId) => {
      const { room } = get();
      if (room) {
        get().emitWhenConnected('kickUser', { roomId: room.id, targetSocketId }).catch((error) => {
          set({ error: { message: error.message } });
        });
      }
    },

    // --- 管理員 Actions ---
    adminAuth: (password) => {
      pendingAdminFetch = undefined;
      const generation = ++authGeneration;
      set({ adminIsAuthenticated: false, adminAuthPending: true, adminData: null, adminAuthError: null, adminAuthAttempts: 0 });
      return get().emitWhenConnected('adminAuth', { password }).then(response => {
        if (generation !== authGeneration) return;
        const authError = response.locked
          ? '\u5bc6\u78bc\u8f38\u5165\u932f\u8aa4\u5df2\u9054\u4e0a\u9650\uff0c\u8acb\u7a0d\u5f8c\u518d\u8a66'
          : `\u5bc6\u78bc\u5df2\u8f38\u5165\u932f\u8aa4 ${response.attempts || 0} \u6b21`;
        set({
          adminIsAuthenticated: response.success === true,
          adminAuthPending: false,
          adminAuthError: response.success ? null : (response.message || authError),
          adminAuthAttempts: response.success ? 0 : (response.attempts || 0),
          adminAuthMaxAttempts: response.maxAttempts || null,
        });
      }).catch(error => {
        if (generation !== authGeneration) return;
        if (error.code === 'ACK_TIMEOUT') socket.disconnect();
        set({ adminIsAuthenticated: false, adminAuthPending: false, adminData: null, adminAuthError: error.message });
      });
    },

    fetchAdminData: () => {
      if (!get().adminIsAuthenticated || !socket.connected) return;
      if (pendingAdminFetch) return pendingAdminFetch;
      const generation = authGeneration;
      pendingAdminFetch = get().emitWhenConnected('adminGetData').then(response => {
        if (generation === authGeneration && response.adminData) set({ adminData: response.adminData });
      }).catch(error => {
        if (generation !== authGeneration) return;
        set({
          adminAuthError: error.message,
          ...(error.code === 'UNAVAILABLE' ? {} : { adminIsAuthenticated: false, adminData: null }),
        });
      }).finally(() => {
        if (generation === authGeneration) pendingAdminFetch = undefined;
      });
      return pendingAdminFetch;
    },

    adminLogout: () => {
      authGeneration++;
      pendingAdminFetch = undefined;
      set({ adminIsAuthenticated: false, adminAuthPending: false, adminData: null, adminAuthError: null });
      if (socket.connected) return get().emitWhenConnected('adminLogout').catch(() => socket.disconnect());
      request.cancel();
      socket.disconnect();
    },

    adminDeleteRoom: roomId => performAdminAction('adminDeleteRoom', { roomId }),
    adminDeleteUser: (roomId, userId) => performAdminAction('adminDeleteUser', { roomId, userId }),
    adminNuke: () => performAdminAction('adminNuke'),
  }));
  return { store, dispose: () => {
    checkGeneration++;
    authGeneration++;
    pendingRoomCheck = undefined;
    pendingAdminFetch = undefined;
    request.cancel();
    socket.disconnect();
    disposeHandlers?.();
    store.setState({ isSocketInitialized: false, isConnected: false, isReconnecting: false, clientId: null, room: null, adminIsAuthenticated: false, adminAuthPending: false, adminData: null });
  } };
}
