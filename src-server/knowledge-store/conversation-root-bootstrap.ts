/**
 * Boot-time wiring for the `root:conversations` K2 root (archive#1879). Two
 * distinct actions, deliberately gated differently:
 *
 *   1. `provider.registerAdapter(...)` — ALWAYS runs, unconditionally. This is
 *      an in-memory `Map.set` (`KnowledgeAdapterRegistry.register`), zero I/O,
 *      so it costs nothing to register even when the root itself never gets
 *      created — mirrors `runtime-service-bootstrap.ts`'s own precedent for
 *      constructing `KnowledgeStoreProvider` unconditionally while its FLAG-
 *      gated behavior lives downstream.
 *   2. The root itself — gated on `AppConfig.knowledgeStores === true`, this
 *      flag's first real enforcement point (`runtime-service-bootstrap.ts`'s
 *      doc comment names exactly this: "whichever K3+ work adds a route/
 *      service that both checks the flag... and calls this provider"). This
 *      is also the ONLY durable write this module ever performs.
 *
 * The root is created via a DIRECT `persistence.saveKnowledgeStoreRoot`
 * upsert, never `KnowledgeStoreProvider.createRoot` — `createRoot`'s
 * `generateRootId` mints `root:personal`/`root:personal:2`/... for the
 * `{ kind: 'personal' }` scope this root uses, which would either poach the
 * real `root:personal` id (if no personal store exists yet) or mint an
 * incrementing suffix (if one does) — neither is `root:conversations`, the
 * stable id every other part of this feature (the adapter, the CLI, the
 * index) is written against. `getRoot`, a plain read, is still used to check
 * for an existing root first, so re-running this at every boot is a true
 * no-op once the root exists (idempotent, and never rewrites `createdAt`).
 */

import type { AppConfig } from '@kontourai/station-contracts/config';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import type {
  InternalSessionReadScope,
  SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import { getOrchestrationDatabasePath } from '../domain/migrations/003-orchestration-events.js';
import { isHostedTenantExecutionRequired } from '../runtime/bootstrap/runtime-tenant-context.js';
import {
  currentKnowledgeReadScope,
  currentRequestHoldFilter,
} from '../runtime/request-read-authority-context.js';
import {
  CONVERSATION_ROOT_ID,
  CONVERSATION_STORE_ADAPTER_ID,
  type ConversationFileStoreReader,
  type ConversationSessionReader,
  createConversationStoreAdapterDescriptor,
} from './adapters/conversation-store.js';
import type {
  KnowledgeStoreProvider,
  KnowledgeStoreRootPersistence,
} from './knowledge-store-provider.js';

interface EnsureConversationKnowledgeRootDeps {
  provider: KnowledgeStoreProvider;
  /** The same `KnowledgeStoreRootPersistence` the provider itself was
   * constructed with (`FileStorageAdapter` in production) — a direct
   * dependency so this module can upsert the stable-id root without going
   * through `createRoot`'s id-generation (see module doc). */
  persistence: KnowledgeStoreRootPersistence;
  sessionReader: ConversationSessionReader;
  fileStores: Map<string, ConversationFileStoreReader>;
  getUserId: () => string | undefined;
  canReadFileOwner?: (requesterId: string, ownerId: string) => boolean;
  /**
   * Request authority applies to both legs. The file-memory OS alias maps
   * only to the operator's personal account; principal owners retain their
   * ordinary owner and account access.
   */
  getReadAuthority?: () =>
    | SessionReadAuthority
    | InternalSessionReadScope
    | undefined;
  /** #5869: see the conversation adapter's `isHeldFromRequest`. */
  isHeldFromRequest?: (conversationId: string) => boolean;
  /** `projectHomeDir` — used only to derive the documentary `storeRoot` path
   * (`{projectHomeDir}/data/orchestration.sqlite`) recorded on the root for
   * Settings/CLI listings; the adapter itself never reads this path (see
   * `conversation-store.ts`'s `createConversationStoreAdapterDescriptor` doc). */
  projectHomeDir: string;
  /** `AppConfig.knowledgeStores` — read by the caller (may be `undefined`
   * pre-boot), compared with `=== true` here so an absent/off flag behaves
   * identically (byte-identical to today, per `AppConfig.knowledgeStores`'s
   * own doc comment). */
  knowledgeStoresEnabled: AppConfig['knowledgeStores'];
}

export async function ensureConversationKnowledgeRoot(
  deps: EnsureConversationKnowledgeRootDeps,
): Promise<void> {
  // The conversation adapter has one process-global file-store leg and its
  // root has a personal scope.  Hosted tenants cannot soundly bind either to
  // the request that later asks to index/search, so suppress the entire
  // projection (including a pre-existing root) rather than registering an
  // adapter whose fallback authority could read shared history.
  if (isHostedTenantExecutionRequired()) return;

  // Action 1 — always, unconditionally, zero I/O.
  deps.provider.registerAdapter(
    createConversationStoreAdapterDescriptor({
      sessionReader: deps.sessionReader,
      fileStores: deps.fileStores,
      getUserId: deps.getUserId,
      canReadFileOwner: deps.canReadFileOwner,
      ...(deps.getReadAuthority
        ? { getReadAuthority: deps.getReadAuthority }
        : {}),
      ...(deps.isHeldFromRequest
        ? { isHeldFromRequest: deps.isHeldFromRequest }
        : {}),
    }),
  );

  // Action 2 — the flag's first real enforcement point.
  if (deps.knowledgeStoresEnabled !== true) return;

  const existing = await deps.provider.getRoot(CONVERSATION_ROOT_ID);
  if (existing) return;

  const root: KnowledgeStoreRoot = {
    id: CONVERSATION_ROOT_ID,
    scope: { kind: 'personal' },
    adapterId: CONVERSATION_STORE_ADAPTER_ID,
    storeRoot: getOrchestrationDatabasePath(deps.projectHomeDir),
    displayName: 'Conversation history',
    createdAt: new Date().toISOString(),
  };
  await deps.persistence.saveKnowledgeStoreRoot(root);
}

/**
 * The runtime's conversation-knowledge registration, with its read scope
 * fixed: sessions are read as the principal of the `/api/knowledge` request
 * the adapter runs inside, or, while the Station indexer builds the shared
 * index/graph, as ALL sessions (every read path re-checks the caller before
 * showing a record), and none are read outside either. Legacy file-memory conversations keep their OS-alias
 * key. Station runtime calls this; it takes no authority parameter, so its
 * composition cannot substitute a constant reader.
 */
export async function registerRuntimeConversationKnowledgeRoot(deps: {
  provider: KnowledgeStoreProvider;
  persistence: KnowledgeStoreRootPersistence;
  /** The orchestration service, structurally. */
  sessions: Pick<
    ConversationSessionReader,
    'listSessionReadModel' | 'sessionQueries'
  > & {
    canUserReadConversation(
      conversationId: string,
      scope: SessionReadAuthority | InternalSessionReadScope,
    ): boolean;
  };
  fileStores: Map<string, ConversationFileStoreReader>;
  fileMemoryUserId: () => string | undefined;
  canReadFileOwner: (requesterId: string, ownerId: string) => boolean;
  projectHomeDir: string;
  knowledgeStoresEnabled: AppConfig['knowledgeStores'];
}): Promise<void> {
  await ensureConversationKnowledgeRoot({
    provider: deps.provider,
    persistence: deps.persistence,
    sessionReader: {
      listSessionReadModel: (scope, options) =>
        deps.sessions.listSessionReadModel(scope, options),
      sessionQueries: deps.sessions.sessionQueries,
      // The cheap readability check the graph reads use (no transcript).
      canReadConversation: (conversationId, scope) =>
        deps.sessions.canUserReadConversation(conversationId, scope),
    },
    fileStores: deps.fileStores,
    getUserId: deps.fileMemoryUserId,
    canReadFileOwner: deps.canReadFileOwner,
    getReadAuthority: currentKnowledgeReadScope,
    // #5869: a held automation chat is kept from another chat's Agent here as
    // on every other read; the runtime binds the check per request.
    isHeldFromRequest: (conversationId) =>
      currentRequestHoldFilter()?.(conversationId) ?? false,
    projectHomeDir: deps.projectHomeDir,
    knowledgeStoresEnabled: deps.knowledgeStoresEnabled,
  });
}
