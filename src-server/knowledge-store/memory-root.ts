import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  assertAdapterBoundTo,
  type KitRecord as CorpusRecord,
  type CreateInput,
  type KitCreateProposal,
  KitDefaultStoreAdapter,
  type ProposeEvidence,
} from '@kontourai/corpus-store';
import { StaleRevisionError } from '@kontourai/corpus-store/errors';
import type { MemoryDeletionPreview } from '@kontourai/station-contracts/knowledge-memory';
import type {
  KitRecord,
  KnowledgeStoreAdapter,
  KnowledgeStoreRoot,
} from '@kontourai/station-contracts/knowledge-store';
import {
  isSessionReadAuthority,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { FileStorageConflictError } from '../domain/project-file-transactions.js';
import { assertExistingPathInside } from '../utils/path-containment.js';
import { resolveHomeDir } from '../utils/paths.js';
import type { ChatMemoryPolicy } from './chat-memory-policy.js';
import { ReadOnlyStoreError } from './errors.js';
import type {
  KnowledgeStoreProvider,
  KnowledgeStoreRootPersistence,
} from './knowledge-store-provider.js';
import {
  assertKnowledgeWriteAuthority,
  withKnowledgeWriteAuthority,
} from './knowledge-write-authority.js';

export const MEMORY_ADAPTER_ID = 'corpus-private-memory';

/** The one derivation of an owner's directory and root id; review records use the same key. */
export function memoryOwnerHash(owner: string): string {
  return createHash('sha256').update(owner).digest('hex');
}

/** Corpus tombstones are not ordinary Knowledge records. The erasure surface owns their projection. */
function readableRecord(record: CorpusRecord): KitRecord | null {
  const { status, ...rest } = record;
  if (status === 'purged') return null;
  return status === undefined ? rest : { ...rest, status };
}

export interface DeletedMemories {
  rootId: string;
  owner: string;
  recordIds: string[];
  /** Every proposal, deleted ones without their text. */
  proposals: KitCreateProposal[];
}

/** From the marks the store leaves on what was deleted. */
async function deletedMemories(
  root: KnowledgeStoreRoot,
  adapter: KitDefaultStoreAdapter,
): Promise<DeletedMemories | null> {
  const owner = root.readPolicy?.ownerId;
  const proposals = await adapter.listProposals();
  const gone = proposals.filter((proposal) => proposal.erasure);
  if (!owner || gone.length === 0) return null;
  return {
    rootId: root.id,
    owner,
    recordIds: gone.flatMap(({ record_id }) => (record_id ? [record_id] : [])),
    proposals,
  };
}

function reader(
  adapter: KitDefaultStoreAdapter,
  check: () => void,
): KnowledgeStoreAdapter {
  const refused = async (): Promise<never> => {
    throw new ReadOnlyStoreError('mutation');
  };
  return {
    create: refused,
    update: refused,
    link: refused,
    propose: refused,
    apply: refused,
    reject: refused,
    supersede: refused,
    retire: refused,
    get: async (id) => {
      check();
      const record = await adapter.get(id);
      return record ? readableRecord(record) : null;
    },
    getLinks: (id) => {
      check();
      return adapter.getLinks(id);
    },
    listByCategory: async (category, options) => {
      check();
      return (await adapter.listByCategory(category, options)).flatMap(
        (record) => {
          const visible = readableRecord(record);
          return visible ? [visible] : [];
        },
      );
    },
    listByType: async (type, options) => {
      check();
      return (await adapter.listByType(type, options)).flatMap((record) => {
        const visible = readableRecord(record);
        return visible ? [visible] : [];
      });
    },
  };
}

/** The manager is an internal host seam; callers must supply request-derived authority. */
export class MemoryRootManager {
  private readonly adapters = new Map<string, KitDefaultStoreAdapter>();
  private readonly home: string;

  constructor(
    private readonly store: KnowledgeStoreProvider,
    private readonly persistence: KnowledgeStoreRootPersistence,
    home: string,
    private readonly enabled: () => boolean,
    private readonly chatMemory?: ChatMemoryPolicy,
  ) {
    this.home = resolve(home);
    store.registerAdapter({
      id: MEMORY_ADAPTER_ID,
      displayName: 'Private memory',
      validateRegistration: (root) => {
        if (!this.isMemoryRoot(root))
          throw new Error('Private memory registration is invalid.');
      },
      create: async ({ storeRoot }) =>
        reader(this.corpus(storeRoot), () => {
          this.corpus(storeRoot);
        }),
    });
  }

  isMemoryRoot(root: KnowledgeStoreRoot): boolean {
    const owner = root.readPolicy?.ownerId;
    if (!owner) return false;
    const hash = createHash('sha256').update(owner).digest('hex');
    try {
      return (
        root.id === `root:memory:${hash}` &&
        this.verify(
          root,
          owner,
          join(this.home, 'knowledge', 'memory', hash),
        ) === root
      );
    } catch {
      return false;
    }
  }

  private requireOwner(authority: SessionReadAuthority | undefined): string {
    if (
      !this.enabled() ||
      !isSessionReadAuthority(authority) ||
      authority.mode !== 'personal' ||
      !authority.userId.trim()
    )
      throw new Error('Private memory is unavailable.');
    return authority.userId;
  }

  private corpus(path: string): KitDefaultStoreAdapter {
    if (!this.enabled()) throw new Error('Private memory is unavailable.');
    const existing = this.adapters.get(path);
    if (existing) {
      assertExistingPathInside(this.home, path, 'Private memory root');
      assertAdapterBoundTo(existing, path);
      return existing;
    }
    const adapter = this.open(path, this.enabled);
    this.adapters.set(path, adapter);
    return adapter;
  }

  private open(path: string, allowed: () => boolean): KitDefaultStoreAdapter {
    assertExistingPathInside(this.home, path, 'Private memory root');
    const home = this.home;
    const adapter = new KitDefaultStoreAdapter({
      storeRoot: path,
      coordinationDirectory: join(
        home,
        'coordination',
        'knowledge-file-transactions',
      ),
      lock: acquireFileMutationLockAsync,
      // Only `deleteMemory` below uses it, for the owner.
      allowPurge: true,
      coordinationIdentity: () => {
        if (!allowed() || resolve(resolveHomeDir()) !== home)
          throw new Error(
            'Station home changed or private memory is unavailable.',
          );
        const stat = lstatSync(home);
        const real = realpathSync.native(home);
        if (!stat.isDirectory() || stat.isSymbolicLink())
          throw new Error('Station home unavailable.');
        return () => {
          const current = lstatSync(home);
          if (
            !allowed() ||
            resolve(resolveHomeDir()) !== home ||
            !current.isDirectory() ||
            current.isSymbolicLink() ||
            current.dev !== stat.dev ||
            current.ino !== stat.ino ||
            realpathSync.native(home) !== real
          )
            throw new Error('Station home changed.');
          assertKnowledgeWriteAuthority(path);
        };
      },
    });
    assertAdapterBoundTo(adapter, path);
    return adapter;
  }

  async findRoot(
    authority: SessionReadAuthority | undefined,
    assertCurrent: () => void,
  ): Promise<KnowledgeStoreRoot | null> {
    const owner = this.requireOwner(authority);
    assertCurrent();
    const hash = createHash('sha256').update(owner).digest('hex');
    const root = await this.store.getRoot(`root:memory:${hash}`);
    this.requireOwner(authority);
    assertCurrent();
    return root
      ? this.verify(root, owner, join(this.home, 'knowledge', 'memory', hash))
      : null;
  }

  async ensureRoot(
    authority: SessionReadAuthority | undefined,
    assertCurrent: () => void,
  ): Promise<KnowledgeStoreRoot> {
    const owner = this.requireOwner(authority);
    assertCurrent();
    const hash = createHash('sha256').update(owner).digest('hex');
    const id = `root:memory:${hash}`;
    const path = join(this.home, 'knowledge', 'memory', hash);
    assertExistingPathInside(this.home, path, 'Private memory root');
    const existing = await this.store.getRoot(id);
    if (existing)
      return this.bindRegisteredRoot(
        this.verify(existing, owner, path),
        authority,
        assertCurrent,
      );
    const root: KnowledgeStoreRoot = {
      id,
      scope: { kind: 'personal' },
      readPolicy: { kind: 'author-private', ownerId: owner },
      registrationId: randomUUID(),
      adapterId: MEMORY_ADAPTER_ID,
      storeRoot: path,
      displayName: 'Private memory',
      createdAt: new Date().toISOString(),
    };
    try {
      assertCurrent();
      await this.persistence.saveKnowledgeStoreRoot(root, {
        createOnly: true,
        assertCurrent: () => {
          this.requireOwner(authority);
          assertCurrent();
        },
      });
      return await this.bindRegisteredRoot(root, authority, assertCurrent);
    } catch (error) {
      if (!(error instanceof FileStorageConflictError)) throw error;
      const current = await this.store.getRoot(id);
      if (!current) throw error;
      this.requireOwner(authority);
      assertCurrent();
      return this.bindRegisteredRoot(
        this.verify(current, owner, path),
        authority,
        assertCurrent,
      );
    }
  }

  private async bindRegisteredRoot(
    root: KnowledgeStoreRoot,
    authority: SessionReadAuthority | undefined,
    assertCurrent: () => void,
  ): Promise<KnowledgeStoreRoot> {
    if (!this.store.withRootRevision)
      throw new Error('Private memory revision is unavailable.');
    const check = () => {
      this.requireOwner(authority);
      assertCurrent();
    };
    check();
    return withKnowledgeWriteAuthority(root.storeRoot, check, () =>
      this.store.withRootRevision!(root, async () => {
        check();
        this.corpus(root.storeRoot);
        return root;
      }),
    );
  }

  private verify(
    root: KnowledgeStoreRoot,
    owner: string,
    path: string,
  ): KnowledgeStoreRoot {
    if (
      root.scope.kind !== 'personal' ||
      root.readPolicy?.kind !== 'author-private' ||
      root.readPolicy.ownerId !== owner ||
      root.adapterId !== MEMORY_ADAPTER_ID ||
      root.storeRoot !== path ||
      !root.registrationId
    )
      throw new Error('Private memory registration is invalid.');
    return root;
  }

  private async withOwner<T>(
    authority: SessionReadAuthority | undefined,
    root: KnowledgeStoreRoot,
    assertCurrent: () => void,
    operation: (adapter: KitDefaultStoreAdapter) => Promise<T>,
  ): Promise<T> {
    const owner = this.requireOwner(authority);
    const hash = createHash('sha256').update(owner).digest('hex');
    this.verify(root, owner, join(this.home, 'knowledge', 'memory', hash));
    if (root.id !== `root:memory:${hash}` || !this.store.withRootRevision)
      throw new Error('Private memory revision is unavailable.');
    return this.store.withRootRevision(root, async () => {
      this.requireOwner(authority);
      assertCurrent();
      return withKnowledgeWriteAuthority(
        root.storeRoot,
        () => {
          this.requireOwner(authority);
          assertCurrent();
        },
        () => operation(this.corpus(root.storeRoot)),
      );
    });
  }

  async listProposals(
    authority: SessionReadAuthority,
    root: KnowledgeStoreRoot,
    assertCurrent: () => void,
  ) {
    return this.withOwner(authority, root, assertCurrent, (adapter) =>
      adapter.listProposals(),
    );
  }

  /**
   * What deleting this memory does, for the question before it. Every memory
   * began as a proposal and keeps its id. `null`: there is none, or no longer.
   */
  async previewDeletion(
    authority: SessionReadAuthority,
    root: KnowledgeStoreRoot,
    assertCurrent: () => void,
    proposalId: string,
  ): Promise<MemoryDeletionPreview | null> {
    return this.withOwner(authority, root, assertCurrent, async (adapter) => {
      const proposal = await adapter.getProposal(proposalId);
      if (!proposal || proposal.erasure) return null;
      const { revision, record } =
        await adapter.previewPurgeProposal(proposalId);
      const titles = async (ids: readonly string[] = []) =>
        (await Promise.all(ids.map((id) => adapter.get(id)))).flatMap(
          (found) => (found ? [found.title] : []),
        );
      return {
        title: proposal.candidate.title,
        revision,
        alsoDeleted: await titles(record?.cascaded),
        kept: await titles(record?.survivors),
      };
    });
  }

  /**
   * Deletes a memory for good. The store marks what is gone without its text;
   * `clean` removes the other copies, and after a crash the marks lead
   * `cleanDeleted` to the same work. `changed`: something was written since
   * the preview, so nothing was deleted.
   */
  async deleteMemory(
    authority: SessionReadAuthority,
    root: KnowledgeStoreRoot,
    assertCurrent: () => void,
    proposalId: string,
    revision: string,
    clean: (deleted: DeletedMemories) => Promise<boolean>,
  ): Promise<'deleted' | 'cleaning' | 'changed' | null> {
    return this.withOwner(authority, root, assertCurrent, async (adapter) => {
      const proposal = await adapter.getProposal(proposalId);
      if (!proposal) return null;
      // Deleted already, for example by a request whose answer got lost.
      if (!proposal.erasure)
        try {
          await adapter.purgeProposal(
            proposalId,
            { agent: authority.userId, rationale: 'The owner deleted it' },
            { expectedRevision: revision },
          );
        } catch (error) {
          if (error instanceof StaleRevisionError) return 'changed';
          throw error;
        }
      const deleted = await deletedMemories(root, adapter);
      return deleted && !(await clean(deleted)) ? 'cleaning' : 'deleted';
    });
  }

  /**
   * At start and on retries: whatever still belongs to a deleted memory, in
   * every root. Turning the preview off does not stop it: the person deleted
   * the memory before that, and nothing of it is shown to anybody here.
   */
  async cleanDeleted(
    clean: (deleted: DeletedMemories) => Promise<boolean>,
  ): Promise<boolean> {
    const withRoot = this.persistence.withKnowledgeStoreRoot?.bind(
      this.persistence,
    );
    if (!withRoot) return true;
    let complete = true;
    for (const root of await this.store.listRoots()) {
      if (!this.isMemoryRoot(root)) continue;
      const cleaned = await withRoot(root, async () => {
        const deleted = await deletedMemories(
          root,
          this.open(root.storeRoot, () => true),
        );
        return !deleted || (await clean(deleted));
      });
      complete &&= cleaned;
    }
    return complete;
  }

  async applyCreate(
    authority: SessionReadAuthority,
    root: KnowledgeStoreRoot,
    assertCurrent: () => void,
    proposalId: string,
  ) {
    return this.withOwner(authority, root, assertCurrent, (adapter) =>
      adapter.applyCreate(proposalId, authority.userId),
    );
  }

  async rejectCreate(
    authority: SessionReadAuthority,
    root: KnowledgeStoreRoot,
    assertCurrent: () => void,
    proposalId: string,
    rationale: string,
  ) {
    return this.withOwner(authority, root, assertCurrent, (adapter) =>
      adapter.rejectCreate(proposalId, authority.userId, rationale),
    );
  }

  /** The host must attest proposerId to the actual proposer; request data alone is not authority. */
  async propose(
    authority: SessionReadAuthority,
    root: KnowledgeStoreRoot,
    assertCurrent: () => void,
    candidate: CreateInput,
    evidence: ProposeEvidence,
    proposerId: string,
    requestKey: string,
  ): Promise<string> {
    const capturedCandidate = structuredClone(candidate);
    const capturedEvidence = structuredClone(evidence);
    const capture = this.chatMemory?.captureGuard(
      authority.userId,
      capturedCandidate,
    );
    return this.withOwner(
      authority,
      root,
      () => {
        assertCurrent();
        capture?.();
      },
      (adapter) =>
        adapter.proposeCreate(capturedCandidate, proposerId, capturedEvidence, {
          requestKey,
        }),
    );
  }
}
