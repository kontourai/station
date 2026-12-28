import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { publishJsonFileWithOwnedLock } from '@kontourai/station-shared/json-file-storage';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import type {
  ChatsOfNumber,
  Conversation,
  ConversationQueryOptions,
} from '../../domain/conversation-memory-storage.js';
import { tornRecordQuarantinePath } from './memory-adapter-messages.js';
import { withFileMutation } from './memory-adapter-mutation-queue.js';
import {
  isOnePlainPart,
  type MemoryAdapterPaths,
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

/** A new chat can't go by a number that is in use. */
export class ConversationNumberInUseError extends Error {
  constructor() {
    super('Conversation not found');
    this.name = 'ConversationNumberInUseError';
  }
}

/** Where a record that can't be made out is kept when a new one takes its place. */
const unreadableRecordPath = (recordPath: string) => `${recordPath}.unreadable`;

export interface MemoryConversationStore {
  loadConversationFromDisk(
    conversationId: string,
  ): Promise<Conversation | null>;
  persistConversation(conversation: Conversation): Promise<void>;
  chatsOfNumber(conversationId: string): Promise<ChatsOfNumber>;
  /**
   * A new record, only under a number nothing goes by. `mayGoOn` decides about
   * what is left of a damaged chat, and one put aside; a whole one is never
   * written over.
   */
  createConversation(
    conversation: Conversation,
    mayGoOn?: (left: ChatsOfNumber) => boolean,
  ): Promise<void>;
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
    if (!isOnePlainPart(conversationId)) return null;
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

  /** Unlike `existsSync`, throws when it can't be told. */
  function exists(path: string): boolean {
    try {
      return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    } catch (error) {
      // Nothing is kept where a folder is a file, or under a name no file can have.
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOTDIR' || code === 'ENAMETOOLONG') return false;
      throw error;
    }
  }

  /** Cut off or not, a record may still say whose it was. */
  function ownerNamedIn(text: string): string | undefined {
    const named = /"userId"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
    try {
      return named === undefined ? undefined : (JSON.parse(named) as string);
    } catch {
      return undefined;
    }
  }

  const toldClosed = new Set<string>();
  /** Once per folder: other people wait until it is put right. */
  function tellClosed(folder: string, error: unknown): void {
    if (toldClosed.has(folder)) return;
    toldClosed.add(folder);
    logger.error(
      "A folder with chats can't be looked into, so other people's chats don't start",
      { folder: paths.fromHome(folder), error },
    );
  }

  /** `undefined`: it can't be looked into. */
  async function foldersIn(path: string): Promise<string[] | undefined> {
    try {
      return (await readdir(path, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      tellClosed(path, error);
      return undefined;
    }
  }

  async function chatsOfNumber(
    conversationId: string,
  ): Promise<ChatsOfNumber & { whole: boolean }> {
    if (!isOnePlainPart(conversationId))
      return { owners: [], damaged: false, files: [], whole: false };
    const agents = paths.getAgentsDir();
    const own = await foldersIn(agents);
    const aside = await foldersIn(join(agents, SET_ASIDE_AGENT_CHATS_DIR));
    const folders = [
      ...(own ?? []),
      ...(aside ?? []).map((name) => join(SET_ASIDE_AGENT_CHATS_DIR, name)),
    ];
    let closed = own === undefined || aside === undefined;
    const unopened: string[] = [];
    const owners: string[] = [];
    const left: string[] = [];
    const unreadable: string[] = [];
    let readable = false;
    let whole = false;
    for (const folder of folders) {
      const [record, kept, ...others] = conversationAssetPaths(
        folder,
        conversationId,
      );
      let isThere: boolean;
      let hasLeft: boolean;
      try {
        isThere = exists(record);
        hasLeft = !isThere && [kept, ...others].some(exists);
      } catch (error) {
        // One folder that can't be looked into says nothing about the others.
        closed = true;
        tellClosed(join(agents, folder), error);
        continue;
      }
      if (isThere) {
        const text = await readFile(record, 'utf-8').catch(() => undefined);
        if (text === undefined) {
          unopened.push(paths.fromHome(record));
          continue;
        }
        try {
          const { userId } = JSON.parse(text) as { userId?: unknown };
          owners.push(typeof userId === 'string' ? userId : '');
          readable = true;
          // One put aside is in nobody's way, but it is still somebody's.
          whole ||= !folder.startsWith(SET_ASIDE_AGENT_CHATS_DIR);
        } catch {
          unreadable.push(record);
          const named = ownerNamedIn(text);
          if (named !== undefined) owners.push(named);
        }
        continue;
      }
      if (hasLeft) {
        left.push(record);
        // Put aside for a new record that was never written.
        if (exists(kept)) {
          const text = await readFile(kept, 'utf-8').catch(() => undefined);
          const named = text === undefined ? undefined : ownerNamedIn(text);
          if (text === undefined) unopened.push(paths.fromHome(kept));
          else if (named !== undefined) owners.push(named);
        }
      }
    }
    return {
      owners,
      damaged: unreadable.length > 0 || (left.length > 0 && !readable),
      files: [...unreadable, ...(readable ? [] : left)].map((path) =>
        paths.fromHome(path),
      ),
      ...(unopened.length > 0 ? { unopened } : {}),
      ...(closed ? { closed: true as const } : {}),
      whole,
    };
  }

  function createConversation(
    conversation: Conversation,
    mayGoOn: (left: ChatsOfNumber) => boolean = () => false,
  ): Promise<void> {
    // One at a time per number, whichever store or process of this home it comes
    // from. Mac and Windows take upper and lower case for the same file.
    const number = createHash('sha256')
      .update(conversation.id.normalize('NFC').toLowerCase())
      .digest('hex');
    const lock = join(paths.getAgentsDir(), `.chat-${number}`);
    const run = async () => {
      const { whole, ...left } = await chatsOfNumber(conversation.id);
      const free =
        left.owners.length === 0 &&
        !left.damaged &&
        !left.unopened &&
        !left.closed;
      if (whole || (!free && !mayGoOn(left)))
        throw new ConversationNumberInUseError();
      const record = paths.getConversationPath(
        conversation.resourceId,
        conversation.id,
      );
      if (exists(record)) {
        const kept = unreadableRecordPath(record);
        if (exists(kept)) throw new ConversationNumberInUseError();
        await rename(record, kept);
      }
      await persistConversation(conversation);
    };
    return withFileMutation(lock, async () => {
      await mkdir(paths.getAgentsDir(), { recursive: true });
      const release = await acquireFileMutationLockAsync(lock);
      try {
        await run();
      } finally {
        await release();
      }
    });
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
    const record = paths.getConversationPath(resourceId, conversationId);
    const messages = paths.getMessagesPath(resourceId, conversationId);
    return [
      record,
      unreadableRecordPath(record),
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
    if (!isOnePlainPart(conversationId)) return;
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
    chatsOfNumber: async (conversationId) => {
      const { whole: _whole, ...found } = await chatsOfNumber(conversationId);
      return found;
    },
    createConversation,
    updateConversation,
    touchConversation,
    resolveResourceId,
    listAgentConversations,
    loadAllConversations,
    deleteConversationAssets,
    deleteOwnedConversation,
  };
}
