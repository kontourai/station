import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { publishJsonFileWithOwnedLock } from '@kontourai/station-shared/json-file-storage';
import type {
  Conversation,
  ConversationQueryOptions,
} from '../../domain/conversation-memory-storage.js';
import { tornRecordQuarantinePath } from './memory-adapter-messages.js';
import {
  MemoryAdapterPaths,
  SET_ASIDE_AGENT_CHATS_DIR,
} from './memory-adapter-paths.js';

export function applyConversationQueryOptions(
  conversations: Conversation[],
  options?: ConversationQueryOptions,
): Conversation[] {
  if (!options) {
    return conversations.slice();
  }

  let filtered = conversations.slice();

  if (options.userIds) {
    const userIds = new Set(options.userIds);
    filtered = filtered.filter((conversation) =>
      userIds.has(conversation.userId),
    );
  } else if (options.userId) {
    filtered = filtered.filter(
      (conversation) => conversation.userId === options.userId,
    );
  }

  if (options.resourceId) {
    filtered = filtered.filter(
      (conversation) => conversation.resourceId === options.resourceId,
    );
  }

  const orderBy = options.orderBy ?? 'updated_at';
  const orderDirection = options.orderDirection === 'ASC' ? 1 : -1;

  if (orderBy === 'title') {
    filtered.sort((a, b) => a.title.localeCompare(b.title) * orderDirection);
  } else {
    const key = orderBy === 'created_at' ? 'createdAt' : 'updatedAt';
    filtered.sort((a, b) => {
      const aDate = new Date(a[key]).getTime();
      const bDate = new Date(b[key]).getTime();
      return (aDate - bDate) * orderDirection;
    });
  }

  const offset = options.offset ?? 0;
  const limit = options.limit ?? filtered.length;
  return filtered.slice(offset, offset + limit);
}

export interface MemoryConversationStore {
  loadConversationFromDisk(
    conversationId: string,
  ): Promise<Conversation | null>;
  persistConversation(conversation: Conversation): Promise<void>;
  /**
   * Serialized read-compute-write update, closing the TOCTOU class a plain
   * "read outside, write inside" `updateConversation` has (archive#1566
   * review HIGH): `updater` runs INSIDE the same per-conversation queue
   * `persistConversation` already uses, so it always observes the latest
   * committed state — including a write from a concurrent
   * `updateConversation`/`persistConversation` call queued just before it —
   * never a snapshot taken before this call was even queued. Returning
   * `null` from `updater` skips the write entirely (e.g. "someone else's
   * update already made mine redundant/wrong") and the current record is
   * returned unchanged. Throws if the conversation does not exist, matching
   * the prior (object-form-only) `FileMemoryAdapter.updateConversation`
   * behavior.
   */
  updateConversation(
    conversationId: string,
    updater: (current: Conversation) => Partial<Conversation> | null,
  ): Promise<Conversation>;
  touchConversation(conversationId: string): Promise<void>;
  resolveResourceId(conversationId?: string, userId?: string): Promise<string>;
  listAgentConversations(resourceId: string): Promise<Conversation[]>;
  loadAllConversations(): Promise<Conversation[]>;
  deleteOwnedConversation(
    conversationId: string,
    canDelete: (current: Conversation) => boolean,
  ): Promise<boolean>;
  /** Everywhere: with its Agent, if it has one, and among chats put aside. */
  deleteConversationAssets(
    resourceId: string | undefined,
    conversationId: string,
  ): Promise<void>;
}

export function createMemoryConversationStore(options: {
  paths: MemoryAdapterPaths;
  logger: Pick<Console, 'error'>;
}): MemoryConversationStore {
  const { paths, logger } = options;
  const conversationCache = new Map<string, Conversation>();
  const conversationResourceCache = new Map<string, string>();
  // archive#1566: shared by both `persistConversation` and
  // `updateConversation` (same map, same per-conversation-id queue slot) —
  // the mixed value type (`Promise<void>` writes, `Promise<Conversation>`
  // read-compute-writes) is exactly what lets the two interleave safely: an
  // `updateConversation` queued after a `persistConversation` (or another
  // `updateConversation`) always chains onto that predecessor and reads its
  // committed result, never a pre-queue snapshot.
  const conversationPersistence = new Map<string, Promise<unknown>>();

  function cacheConversation(conversation: Conversation): void {
    conversationCache.set(conversation.id, conversation);
    conversationResourceCache.set(conversation.id, conversation.resourceId);
  }

  async function findConversationLocation(
    conversationId: string,
  ): Promise<{ path: string; resourceId: string } | null> {
    const cachedResource = conversationResourceCache.get(conversationId);
    if (cachedResource) {
      const cachedPath = paths.getConversationPath(
        cachedResource,
        conversationId,
      );
      if (existsSync(cachedPath)) {
        return { path: cachedPath, resourceId: cachedResource };
      }
    }

    const agentsDir = paths.getAgentsDir();
    if (!existsSync(agentsDir)) {
      return null;
    }

    const agentEntries = await readdir(agentsDir, { withFileTypes: true });
    for (const entry of agentEntries) {
      if (!entry.isDirectory()) continue;
      const resourceId = entry.name;
      const conversationPath = paths.getConversationPath(
        resourceId,
        conversationId,
      );
      if (existsSync(conversationPath)) {
        return { path: conversationPath, resourceId };
      }
    }

    return null;
  }

  async function loadConversationFromDisk(
    conversationId: string,
    fresh = false,
  ): Promise<Conversation | null> {
    if (!fresh && conversationCache.has(conversationId)) {
      return conversationCache.get(conversationId)!;
    }

    const location = await findConversationLocation(conversationId);
    if (!location) {
      return null;
    }

    try {
      const content = await readFile(location.path, 'utf-8');
      const conversation = JSON.parse(content) as Conversation;
      cacheConversation(conversation);
      return conversation;
    } catch (error) {
      logger.error('Failed to read conversation', { conversationId, error });
      return null;
    }
  }

  /**
   * The actual disk write (atomic publish + cache update), factored out so
   * both `persistConversation` and `updateConversation` can run it from
   * inside their respective queued turn.
   *
   * The temp/fsync/rename/directory-fsync sequence belongs to the shared
   * publisher, which emits the same two-space document this store has always
   * written. It deliberately does NOT acquire `${path}.mutation`: the only
   * writer discipline for a conversation document is the per-conversation
   * in-process queue below, exactly as before this call replaced the
   * hand-rolled block.
   */
  async function writeConversationToDisk(
    conversation: Conversation,
  ): Promise<void> {
    const conversationDir = paths.getConversationsDir(conversation.resourceId);
    // Kept ahead of the publish because it decides the mode of a NEW
    // directory, and this adapter owns the modes in this tree: recursive
    // mkdir never touches an existing directory's mode, so ordering is
    // irrelevant once the directory exists, but the seam would create a
    // missing one 0o700 while every sibling directory the adapter creates
    // takes the umask default.
    await mkdir(conversationDir, { recursive: true });
    const conversationPath = paths.getConversationPath(
      conversation.resourceId,
      conversation.id,
    );
    await publishJsonFileWithOwnedLock(conversationPath, conversation);
    cacheConversation(conversation);
  }

  async function queueConversationMutation<T>(
    conversationId: string,
    mutate: () => Promise<T>,
  ): Promise<T> {
    const predecessor = conversationPersistence.get(conversationId);
    const operation = (predecessor ?? Promise.resolve())
      .catch(() => undefined)
      .then(mutate);
    conversationPersistence.set(conversationId, operation);
    try {
      return await operation;
    } finally {
      if (conversationPersistence.get(conversationId) === operation)
        conversationPersistence.delete(conversationId);
    }
  }

  async function persistConversation(
    conversation: Conversation,
  ): Promise<void> {
    return queueConversationMutation(conversation.id, () =>
      writeConversationToDisk(conversation),
    );
  }

  /**
   * The queued read-compute-write shared by `updateConversation` and
   * `touchConversation`. Resolves `null` when the conversation does not
   * exist; each caller decides what that means.
   */
  async function updateExistingConversation(
    conversationId: string,
    updater: (current: Conversation) => Partial<Conversation> | null,
  ): Promise<Conversation | null> {
    // archive#1566 review HIGH: the read (`loadConversationFromDisk`) and the
    // `updater` decision both run INSIDE this queued turn, chained onto the
    // same per-conversation predecessor `persistConversation` uses — so a
    // concurrent write queued just before this one (whether a plain
    // `persistConversation`/object-form `updateConversation`, or another
    // updater-form call) has already landed and updated the cache by the
    // time `current` is read here. There is no window between "decide" and
    // "write" for a third party to land an update this call never sees.
    return queueConversationMutation(conversationId, async () => {
      const current = await loadConversationFromDisk(conversationId);
      if (!current) {
        return null;
      }

      // The updater gets a defensive copy, never the live cache entry: an
      // updater that mutates its argument in place (the natural-looking
      // pattern) must not be able to diverge the cache from disk —
      // especially when it then returns null to skip the write. Mirrors
      // the clone the public getConversation read path already does.
      const patch = updater({
        ...current,
        ...(current.metadata &&
        typeof current.metadata === 'object' &&
        !Array.isArray(current.metadata)
          ? { metadata: { ...current.metadata } }
          : {}),
      });
      if (!patch) {
        // Skip: no write. Still occupies this queue slot for its full
        // turn, so anything queued after it correctly waits its turn too.
        return current;
      }

      const updated: Conversation = {
        ...current,
        ...patch,
        // Which chat it is and whose never changes, whatever a patch says: the
        // file is named by the one, and who may open it follows the other.
        id: current.id,
        userId: current.userId,
        resourceId: current.resourceId,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      };
      await writeConversationToDisk(updated);
      return updated;
    });
  }

  async function updateConversation(
    conversationId: string,
    updater: (current: Conversation) => Partial<Conversation> | null,
  ): Promise<Conversation> {
    const updated = await updateExistingConversation(conversationId, updater);
    if (!updated) {
      throw new Error(`Conversation ${conversationId} not found`);
    }
    return updated;
  }

  async function touchConversation(conversationId: string): Promise<void> {
    // Runs on every message add and delete, so it overlaps title and metadata
    // updates routinely. It used to read the cached document OUTSIDE the
    // queue and then persist that whole snapshot, which reverted an
    // `updateConversation` still mid-publish (the cache is refreshed only
    // after the publish). An empty patch through the queued updater bumps
    // `updatedAt` on whatever the latest committed document is. A missing
    // conversation stays a no-op.
    await updateExistingConversation(conversationId, () => ({}));
  }

  function extractAgentSlug(userId?: string): string | null {
    if (!userId) return null;
    const match = /^agent:([^:]+)/.exec(userId);
    return match ? match[1] : null;
  }

  async function resolveResourceId(
    conversationId?: string,
    userId?: string,
  ): Promise<string> {
    if (conversationId) {
      const cached = conversationResourceCache.get(conversationId);
      if (cached) {
        return cached;
      }

      const conversation = await loadConversationFromDisk(conversationId);
      if (conversation) {
        return conversation.resourceId;
      }
    }

    return extractAgentSlug(userId) ?? 'default';
  }

  async function listAgentConversations(
    resourceId: string,
  ): Promise<Conversation[]> {
    const conversationsDir = paths.getConversationsDir(resourceId);
    if (!existsSync(conversationsDir)) {
      return [];
    }

    const files = await readdir(conversationsDir);
    const conversations: Conversation[] = [];

    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const path = join(conversationsDir, file);
      try {
        const content = await readFile(path, 'utf-8');
        const conversation = JSON.parse(content) as Conversation;
        cacheConversation(conversation);
        conversations.push(conversation);
      } catch (error) {
        logger.error('Failed to parse conversation file', { file, error });
      }
    }

    return conversations;
  }

  async function loadAllConversations(): Promise<Conversation[]> {
    const agentsDir = paths.getAgentsDir();
    if (!existsSync(agentsDir)) {
      return [];
    }

    const entries = await readdir(agentsDir, { withFileTypes: true });
    const conversations: Conversation[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const agentConversations = await listAgentConversations(entry.name);
      conversations.push(...agentConversations);
    }

    return conversations;
  }

  /** The chat's own record first. */
  function conversationAssetPaths(
    resourceId: string,
    conversationId: string,
  ): [record: string, ...rest: string[]] {
    const messages = paths.getMessagesPath(resourceId, conversationId);
    return [
      paths.getConversationPath(resourceId, conversationId),
      messages,
      tornRecordQuarantinePath(messages),
      paths.getConversationWorkingMemoryPath(resourceId, conversationId),
    ];
  }

  function forgetConversation(conversationId: string): void {
    conversationCache.delete(conversationId);
    conversationResourceCache.delete(conversationId);
  }

  /** The chat's files among those put aside, wherever they came from. */
  async function setAsideAssetPaths(conversationId: string): Promise<string[]> {
    const aside = join(paths.getAgentsDir(), SET_ASIDE_AGENT_CHATS_DIR);
    if (!existsSync(aside)) return [];
    return (await readdir(aside)).flatMap((name) =>
      conversationAssetPaths(
        join(SET_ASIDE_AGENT_CHATS_DIR, name),
        conversationId,
      ),
    );
  }

  async function deleteConversationAssets(
    resourceId: string | undefined,
    conversationId: string,
  ): Promise<void> {
    const [record, ...rest] = resourceId
      ? conversationAssetPaths(resourceId, conversationId)
      : [];
    // The chat's own record last: it is what leads here, so a stop in between
    // leaves something that asking again still finds.
    for (const path of [
      ...rest,
      ...(await setAsideAssetPaths(conversationId)),
      ...(record ? [record] : []),
    ]) {
      if (existsSync(path)) await unlink(path);
    }
    forgetConversation(conversationId);
  }

  function deleteOwnedConversation(
    conversationId: string,
    canDelete: (current: Conversation) => boolean,
  ): Promise<boolean> {
    return queueConversationMutation(conversationId, async () => {
      const current = await loadConversationFromDisk(conversationId, true);
      if (!current) return false;
      const aside = await setAsideAssetPaths(conversationId);
      const [record, ...assets] = conversationAssetPaths(
        current.resourceId,
        conversationId,
      );
      if (!existsSync(record)) return false;
      const present = [...assets, ...aside].filter(existsSync);
      if (!canDelete(current)) return false;

      // Submit the admitted file deletion without yielding between its paths.
      // Keep the queue occupied until every unlink settles, even on failure.
      const results = await Promise.allSettled(
        present.map((path) => unlink(path)),
      );
      forgetConversation(conversationId);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
      // Last: it is what leads here, so asking again finds what a failure left.
      await unlink(record);
      return true;
    });
  }

  return {
    loadConversationFromDisk,
    persistConversation,
    updateConversation,
    touchConversation,
    resolveResourceId,
    listAgentConversations,
    loadAllConversations,
    deleteConversationAssets,
    deleteOwnedConversation,
  };
}
