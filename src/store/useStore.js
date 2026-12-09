import { socket } from '../lib/socket';
import { createClientStore } from './createClientStore';

export const { store: useStore, dispose } = createClientStore(socket);

if (import.meta.hot) import.meta.hot.dispose(dispose);
