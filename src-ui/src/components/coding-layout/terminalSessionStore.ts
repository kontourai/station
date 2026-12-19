import { useConnections } from '@kontourai/station-connect';
import { TerminalSessionStore } from '@kontourai/station-sdk';
import { useEffect } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { isPinnedConnection } from '../../platform/native/pinnedConnection';
import { createPinnedSocket } from '../../platform/native/pinnedSocket';

type Entry = { key: string; store: TerminalSessionStore; users: number };

/**
 * One terminal store per selected Station connection: every terminal view on
 * this page shares its single socket. A connection change retires the old
 * store, which ends its views; nothing carries a session to another Station.
 */
let current: Entry | undefined;

function storeFor(key: string, apiBase: string, pinned: boolean): Entry {
  if (current?.key !== key) {
    current?.store.dispose();
    current = {
      key,
      // A Station reached through the pinned local listener gets its socket
      // from the native shell, which pins the listener's key (#6019).
      store: new TerminalSessionStore(
        pinned ? { apiBase, createSocket: createPinnedSocket } : { apiBase },
      ),
      users: 0,
    };
  }
  return current;
}

function storeKey(
  apiBase: string,
  connectionId: string | null | undefined,
  pinned: boolean,
) {
  return `${apiBase}\n${connectionId ?? ''}\n${pinned ? 'pinned' : ''}`;
}

function release(entry: Entry) {
  if (--entry.users > 0) return;
  // Keep the store a moment past its last user, so a remount (a tab move, a
  // layout change) reattaches on the same socket.
  setTimeout(() => {
    if (current === entry && entry.users === 0) {
      entry.store.dispose();
      current = undefined;
    }
  }, 5000);
}

/**
 * The connection's store for a caller outside React (a related-pane open),
 * held until `release`.
 */
export function borrowTerminalSessionStore(
  apiBase: string,
  connectionId: string | null | undefined,
  pinned: boolean,
): { store: TerminalSessionStore; release(): void } {
  const entry = storeFor(
    storeKey(apiBase, connectionId, pinned),
    apiBase,
    pinned,
  );
  ++entry.users;
  let held = true;
  return {
    store: entry.store,
    release() {
      if (!held) return;
      held = false;
      release(entry);
    },
  };
}

export function useTerminalSessionStore(): TerminalSessionStore {
  const { apiBase, connectionId } = useApiBase();
  const pinned = isPinnedConnection(useConnections().activeConnection);
  const entry = storeFor(
    storeKey(apiBase, connectionId, pinned),
    apiBase,
    pinned,
  );
  useEffect(() => {
    ++entry.users;
    return () => release(entry);
  }, [entry]);
  return entry.store;
}
