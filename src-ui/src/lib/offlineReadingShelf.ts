import type { RequestCredentialEvidence } from '@kontourai/station-connect';
import { createStore, update } from 'idb-keyval';

/**
 * The saved copies' shelf, and removing what is on it. Startup loads this
 * much; reading and saving copies (`offlineReading.ts`) loads when used.
 */
export const KEY = 'reading';
let storage: ReturnType<typeof createStore> | undefined;
export const store = () =>
  (storage ??= createStore('station-offline-reading', 'copies'));
export interface OfflineTurn {
  role: 'user' | 'assistant';
  text: string;
}
export interface OfflineCopy {
  conversationId: string;
  savedAt: number;
  expiresAt: number;
  turns: OfflineTurn[];
  truncated: boolean;
}
export interface Shelf {
  namespace: string;
  binding: string;
  buster: string;
  enabled: boolean;
  revision: number;
  copies: OfflineCopy[];
}

export function changed() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('station:offline-reading-changed'));
  if (typeof window.BroadcastChannel === 'function') {
    const channel = new BroadcastChannel('station-offline-reading');
    channel.postMessage(null);
    channel.close();
  }
}

/** Durable authority identity: request ordering and mount epochs change offline. */
export function offlineReadingBinding(
  evidence: RequestCredentialEvidence | null,
) {
  return evidence
    ? JSON.stringify([
        evidence.connectionId,
        evidence.origin,
        evidence.authorityGeneration,
        evidence.credentialState,
      ])
    : null;
}

export async function clearOfflineReading() {
  if (typeof indexedDB === 'undefined') return;
  // Keep a tombstone so a delayed writer cannot recreate a cleared shelf.
  await update<Shelf>(
    KEY,
    (shelf) => ({
      namespace: '',
      binding: '',
      buster: '',
      enabled: false,
      revision: (shelf?.revision ?? 0) + 1,
      copies: [],
    }),
    store(),
  );
  changed();
}

/** Drops the saved copies unless they belong to a namespace `keep` accepts. */
export async function discardOfflineReadingUnless(
  keep: (namespace: string) => boolean,
) {
  await update<Shelf | undefined>(
    KEY,
    (shelf) => {
      if (!shelf || keep(shelf.namespace)) return shelf;
      return {
        ...shelf,
        enabled: false,
        copies: [],
        revision: shelf.revision + 1,
      };
    },
    store(),
  );
  changed();
}
