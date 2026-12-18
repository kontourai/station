/**
 * The one place Station hands its conversation storage to VoltAgent (#6644).
 *
 * `ConversationMemoryStorage` is Station's contract; VoltAgent's `Memory`
 * wants its own `StorageAdapter`. The two are structurally the same apart
 * from one declared type: VoltAgent says `getMessages` returns messages whose
 * `metadata` is `{ createdAt: Date }`, while Station's stores return plain
 * `UIMessage`s and never write `metadata.createdAt`. That was already true
 * before this seam existed (the file adapter returned `any[]`), so declaring
 * it here changes no behavior.
 *
 * `toVoltAgentStorage` widens only that one return type, then assigns the
 * result to `StorageAdapter`, so it stops compiling if any other member of
 * the two interfaces drifts apart. Delete this module with VoltAgent.
 */
import type { StorageAdapter } from '@voltagent/core';
import type { ConversationMemoryStorage } from '../../domain/conversation-memory-storage.js';

type VoltAgentStoredMessages = Awaited<
  ReturnType<StorageAdapter['getMessages']>
>;

/** Station's storage with only the message-read metadata declared VoltAgent's way. */
type StationStorageAsVoltAgentReads = Omit<
  ConversationMemoryStorage,
  'getMessages'
> & {
  getMessages(
    ...args: Parameters<ConversationMemoryStorage['getMessages']>
  ): Promise<VoltAgentStoredMessages>;
};

/** Pass Station's storage to VoltAgent. Identity at runtime. */
export function toVoltAgentStorage(
  storage: ConversationMemoryStorage,
): StorageAdapter {
  // Comparable-only cast: changes nothing but the read metadata type.
  const reads: StationStorageAsVoltAgentReads =
    storage as StationStorageAsVoltAgentReads;
  // Compile-time assertion: the rest of Station's contract is VoltAgent's.
  const voltAgentStorage: StorageAdapter = reads;
  return voltAgentStorage;
}
