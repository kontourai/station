import { mayAnswerServerLogRequest } from '../../security/coding-authority.js';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
/**
 * Conversation Routes - conversation and message management
 */

import { createHash } from 'node:crypto';
import {
  exportThread,
  OUTPUT_FORMATS,
  type OutputFormat,
} from '@kontourai/ferry';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { AUTOMATION_CHAT_HELD_MESSAGE } from '@kontourai/station-contracts/automation';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { ConversationContextBoundaryPolicy } from '@kontourai/station-contracts/conversation-context-boundary';
import { CONVERSATION_INTENT_SUMMARY_MAX_ITEMS } from '@kontourai/station-contracts/conversation-intent-summary';
import {
  CONVERSATION_FORK_REFUSAL_CODES,
  type ConversationListItem,
  type ConversationOpenResolution,
  type ConversationReadState,
  type ConversationReadStateUnavailable,
  SIDE_CHATS_PREVIEW,
} from '@kontourai/station-contracts/orchestration';
import {
  CONVERSATION_CHECKPOINT_MISSING_CODE,
  CONVERSATION_IMPORT_DELETED_CODE,
  PAIRED_STATION_REQUIRED_CODE,
} from '@kontourai/station-contracts/peer-chat';
import { agentAvailableInProject } from '@kontourai/station-contracts/project-reference-integrity';
import { parseConversationStatsResponse } from '@kontourai/station-contracts/runtime';
import {
  isHostedSessionReadAuthority,
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import { conversationToThread } from '@kontourai/station-shared/thread-projection';
import type { SessionUsageAggregate } from '@kontourai/station-shared/usage-fold';
import type { LineageUsageAggregate } from '@kontourai/station-shared/usage-lineage-fold';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import type { FileMemoryAdapter } from '../../adapters/file/memory-adapter.js';
import { isOnePlainPart } from '../../adapters/file/memory-adapter-paths.js';
import {
  excludeChatErrorMarkers,
  latestMessageVersions,
  storedMessageCount,
} from '../../adapters/file/memory-adapter-prompt-view.js';
import { ReservedAgentIdentityError } from '../../domain/agent-registry.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import type { Conversation } from '../../domain/conversation-memory-storage.js';
import type { ConversationRecord } from '../../domain/storage-adapter.js';
import type { BedrockModelCatalog } from '../../providers/llm/bedrock-models.js';
import {
  getTenantRequestContext,
  loadHostedTenantRegistryFromEnvironment,
} from '../../runtime/bootstrap/runtime-tenant-context.js';
import * as ConversationManager from '../../runtime/conversation/conversation-manager.js';
import type { StationControlDispatchScope } from '../../runtime/mcp/station-control-dispatch-scope.js';
import type { RuntimeContext } from '../../runtime/types.js';
import { isNarrowedDeviceRequest } from '../../security/narrowed-operator-device.js';
import type { CurrentRuntimeRequestPrincipalSecurity } from '../../security/runtime-request-security.js';
import {
  isPrincipalScopedAgentRequest,
  stationControlRequestAuthority,
} from '../../security/station-control-request-authority.js';
import {
  publicAgentIdFromRuntimeKey,
  runtimeAgentKey,
} from '../../services/agents/runtime-agent-identity.js';
import type { AutomationChatHoldReader } from '../../services/automation/automation-chat-hold.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  ownerIdsFor,
  sameOwner,
} from '../../services/identity/operator-owner.js';
import {
  isRemoteStationPrincipal,
  mayUseStoredConversation,
} from '../../services/identity/principal-kinds.js';
import { actionOperationActorForRequest } from '../../services/operations/action-operation-authority.js';
import {
  type ActionOperationTrackingService,
  beginActionOperationTracking,
} from '../../services/operations/action-operation-tracker.js';
import {
  type ConversationAcknowledgementStore,
  conversationAcknowledgementKey,
} from '../../services/orchestration/conversation-acknowledgement-store.js';
import {
  FORK_REPLAY_DISCLOSURE,
  selectForkTranscriptSlice,
} from '../../services/orchestration/conversation-fork.js';
import {
  ConversationForkContextError,
  type ConversationForkContextReference,
  type ConversationForkContextSnapshot,
  createConversationForkContext,
  forkMemoryMessages,
  forkRequestMatches,
} from '../../services/orchestration/conversation-fork-context.js';
import { readConversationContextSeedPin } from '../../services/orchestration/conversation-handoff-module.js';
import { ConversationWorkStateStore } from '../../services/orchestration/conversation-work-state-store.js';
import type { ConversationForkProvenance } from '../../services/orchestration/event-store.js';
import { quotedLines } from '../../services/orchestration/quoted-text.js';
import {
  importedConversationMessages,
  importedSourceConversationId,
  importOrCheckpointLookupSchema,
} from '../../services/peers/peer-conversation-handoff.js';
import {
  type AgentConversationVersion,
  type AgentConversationVersionItem,
  type AgentConversationVersionSource,
  ReadMarkerFutureVersionError,
  type ReadMarkerService,
} from '../../services/read-markers/read-marker-service.js';
import type { SummaryRelatedEvidenceObservation } from '../../services/session-summary/conversation-intent-summary-source.js';
import { AuthoritativeConversationIntentSummarySource } from '../../services/session-summary/conversation-intent-summary-source.js';
import {
  FileSessionSummaryStore,
  type SessionSummaryCoordinate,
  SessionSummaryCoordinator,
  type StoredSessionSummary,
  type StoredSessionSummaryV1,
} from '../../services/session-summary/session-summary-store.js';
import {
  chatTitleRegenerated,
  conversationMessageSearches,
  conversationOps,
} from '../../telemetry/metrics.js';
import { isRecord } from '../../utils/is-record.js';
import type { Logger } from '../../utils/logger.js';
import {
  automationChatHeldChangeRefusal,
  automationChatHeldFromRequest,
  automationChatHeldReadRefusal,
  automationChatSendsOutside,
} from '../automation-chat-held-refusal.js';
import {
  confirmDefaultSetStart,
  type DefaultSetStartRequest,
  type DelegationTargetDirectory,
  decideDefaultSetStart,
  recheckDefaultSetStart,
  refuseOutOfScopeDispatch,
} from '../orchestration/dispatch-scope.js';
import {
  contextActionSchema,
  conversationUpdateSchema,
  errorMessage,
  getBody,
  param,
  validate,
} from '../schemas/schemas.js';
import { getCachedUser } from '../system/auth.js';
import {
  createChatConversationId,
  ensureChatConversation,
} from './chat-persistence.js';
import { generateConversationTitle } from './chat-title-generation.js';
import {
  boundedConversationSessionIds,
  CONVERSATION_LINEAGE_TOO_LONG_REFUSAL,
  ConversationLineageTooLongError,
  createConversationMessageReader,
} from './conversation-message-reader.js';
import { conversationOpenCallerAccess } from './conversation-open-caller-access.js';
import {
  mayReachRenameRoute,
  requestedConversationName,
} from './conversation-rename.js';
import { gateSideChatMarker } from './side-chat-marker-gate.js';

export { CONVERSATION_READ_MAX_SESSIONS } from './conversation-message-reader.js';

import {
  conversationIntentRevision,
  generateSessionSummary,
  isSessionSummaryFailure,
  redactIntentSummaryValue,
} from './session-summary-generation.js';

const forkConversationSchema = z
  .object({
    targetAgent: z.string().min(1),
    /** A completed assistant turn id; omitted means the latest completed turn. */
    branchPointTurnId: z.string().min(1).optional(),
    /** Explicitly choosing another workspace is a fork decision, never resume. */
    targetProjectSlug: z.string().min(1).optional(),
    /** Replaying a failed request with this key returns the same child. */
    idempotencyKey: z.string().min(1).max(128).optional(),
    /**
     * `side-chat` records the fork as a side chat of its source. It is offered
     * only while the Side chats preview is on; omitted, the fork is ordinary.
     */
    relation: z.literal('side-chat').optional(),
  })
  .strict();
const CONVERSATION_ID_MAX_LENGTH = 256;

interface ForkContextPorts {
  readConversationForkContextForRequest(
    sourceId: string,
    key: string,
    scope: SessionReadAuthority,
  ): ConversationForkContextReference | undefined;
  reserveConversationForkContext(
    snapshot: ConversationForkContextSnapshot,
    scope: SessionReadAuthority,
  ): ConversationForkContextReference;
  readConversationForkContextSnapshot(
    id: string,
    scope: SessionReadAuthority,
  ): ConversationForkContextSnapshot | undefined;
  publishConversationForkContext(
    event: import('@kontourai/station-contracts/runtime-events').CanonicalRuntimeEvent,
    digest: string,
    scope: SessionReadAuthority,
  ): boolean;
}

export interface NativeForkStoredRoutePorts {
  admission?: Extract<
    ReturnType<
      import('../../security/native-fork-read-admission.js').NativeForkReadAdmissionDomain['bindAtConversationMount']
    >,
    { kind: 'bound' }
  >;
  service: Pick<
    import('../../services/orchestration/orchestration-service.js').OrchestrationService,
    'nativeForkStoredReadRequired' | 'readNativeForkStoredCreation'
  >;
}
function hasForkContextPorts(
  store: Partial<ForkContextPorts>,
): store is ForkContextPorts {
  return (
    typeof store.readConversationForkContextForRequest === 'function' &&
    typeof store.reserveConversationForkContext === 'function' &&
    typeof store.readConversationForkContextSnapshot === 'function' &&
    typeof store.publishConversationForkContext === 'function'
  );
}

function parseConversationIdSegment(value: string): string | null {
  return value.length <= CONVERSATION_ID_MAX_LENGTH && isOnePlainPart(value)
    ? value
    : null;
}
const regenerateTitleSchema = z
  .object({ replaceManualTitle: z.boolean().optional() })
  .strict();

function forkRefusal(
  c: Context,
  status: 400 | 403 | 404 | 409,
  code: ConversationForkContextError['code'],
  error: string,
) {
  return c.json({ success: false, code, error }, status);
}

function conversationRouteFailure(
  c: Context,
  logger: Logger,
  message: string,
  error: unknown,
) {
  if (error instanceof ConversationForkContextError)
    return c.json(
      {
        success: false,
        code: error.code,
        error:
          'The requested conversation context is unavailable. Reconcile the fork before continuing.',
      },
      409,
    );
  if (error instanceof ConversationLineageTooLongError) {
    return c.json(
      {
        success: false,
        code: error.code,
        error: CONVERSATION_LINEAGE_TOO_LONG_REFUSAL,
      },
      422,
    );
  }
  if (error instanceof ReservedAgentIdentityError) {
    return c.json(
      { success: false, code: error.code, error: error.message },
      400,
    );
  }
  logger.error(message, { error });
  return c.json({ success: false, error: errorMessage(error) }, 500);
}

function createRequestAuthorityResolver(
  getUserId: () => string,
): (request: Request) => SessionReadAuthority {
  // The registry is deployment configuration loaded while routes are built;
  // the only request input is the context previously installed by verified
  // ingress middleware. Wave 4 may inject the same resolver from its shared
  // runtime wiring, but this fallback is already fail-closed in hosted mode.
  const hostedTenantRegistry = loadHostedTenantRegistryFromEnvironment();
  return (request) =>
    sessionReadAuthorityFromRequest(
      getUserId(),
      getTenantRequestContext(request),
      hostedTenantRegistry,
    );
}

const ONLY_THE_NAME = 'Only the name of this chat can be changed.';

/**
 * A person's rename. It always stamps `titleSource: 'user'` (archive#1566),
 * the durable sign `generateAndPersistAutoTitle` (chat-lifecycle.ts) checks
 * before it writes over a title: a slower generated one never replaces it.
 */
function renamedByPerson(title: string, stored: { metadata?: unknown }) {
  const { metadata } = stored;
  return {
    title,
    metadata: {
      ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>)
        : {}),
      titleSource: 'user',
    },
  };
}

/**
 * Narrow view of the orchestration service used only to refresh native-SDK
 * (Claude/Codex) chats: their turns persist as runtime events, not in the
 * memory store, so when the store has no messages we project the session's
 * events into the same conversation-message shape via the shared projection.
 */
interface SessionMessageReader {
  isRuntimeConversation?(id: string): boolean;
  resolveConversationOpen?(
    id: string,
    authority: SessionReadAuthority,
  ): Promise<ConversationOpenResolution | null>;
  canUserRenameConversation?(
    conversationId: string,
    authority: SessionReadAuthority,
    /** The call came from a device paired with limited access (RD-1). */
    narrowed: boolean,
  ): boolean;
  nameUnstartedFork?(
    conversationId: string,
    name: string,
    authority: SessionReadAuthority,
  ): void;
  /** Name a conversation an engine runs, or clear the name (`undefined`). */
  renameConversation?(
    conversationId: string,
    name: string | undefined,
    authority: SessionReadAuthority,
    /** The call came from a device paired with limited access (RD-1). */
    narrowed: boolean,
  ): { title: string } | undefined;
  readForkConversationTranscript?(
    id: string,
    scope: SessionReadAuthority,
  ):
    | import('../../services/orchestration/conversation-fork-context.js').ForkConversationTranscriptRead
    | null
    | undefined;
  readForkConversation?(
    id: string,
    scope: SessionReadAuthority,
  ):
    | {
        id: string;
        resourceId: string;
        userId: string;
        title: string;
        createdAt: string;
        updatedAt: string;
        metadata: Record<string, unknown>;
      }
    | null
    | undefined;
  deleteUnstartedConversationForkContext?(
    id: string,
    scope: SessionReadAuthority,
    isCurrent?: () => boolean,
  ): Promise<boolean>;
  readSessionMessages(
    threadId: string,
    authority: SessionReadAuthority,
  ): ConversationMessage[];
  /**
   * #3112: the conversation's execution Sessions in lineage order (the id
   * itself when it has none). A follow-up the root Session could not take
   * runs in a successor, and its turns are stored under that Session's id.
   */
  conversationSessionIds?(conversationId: string): readonly string[];
  /**
   * #3112: the conversation a successor execution Session continues. A
   * successor keeps its own file-store record (its turns are stored under
   * its id), but it is part of that conversation, never one of its own.
   */
  successorConversationId?(sessionId: string): string | undefined;
  /**
   * Fold a native-SDK session's persisted events into engine-agnostic usage
   * totals (archive#1299) — the stats-route counterpart to
   * `readSessionMessages`'s messages-route compatibility path. Optional so a reader
   * that predates this method (e.g. an older test double) still type-checks;
   * the stats route treats its absence the same as an empty session.
   */
  readSessionUsage?(
    threadId: string,
    authority: SessionReadAuthority,
  ): SessionUsageAggregate;
  /** #3112: `readSessionUsage` across the conversation's whole lineage. */
  readConversationUsage?(
    conversationId: string,
    authority: SessionReadAuthority,
  ): LineageUsageAggregate;
  listConversationHistoryPage(
    authority: SessionReadAuthority,
    options: {
      limit: number;
      cursor?: string;
      agentSlug?: string;
      signal?: AbortSignal;
    },
  ): Promise<{
    items: ConversationListItem[];
    hasMore: boolean;
    nextCursor?: string;
  }>;
  readSessionConversation(
    threadId: string,
    authority: SessionReadAuthority,
  ): Promise<{
    id: string;
    agentSlug: string;
    projectSlug?: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    messageCount: number;
    mutable: false;
  } | null>;
  /**
   * The source transcript a fork cuts at its branch point, read the way a
   * handoff reads the history it carries (`ConversationLineage
   * .readConversationForkSource`). Null when absent or not wholly readable.
   */
  readConversationForkSource?(
    conversationId: string,
    authority: SessionReadAuthority,
  ): Promise<{
    messages: ConversationMessage[];
    title?: string;
    projectSlug?: string;
  } | null>;
  /** Bounded, authority-checked runtime facts for derived-summary revision. */
  readConversationEventWindow?(
    conversationId: string,
    options: {
      cursor?: string;
      turnLimit: number;
      authority: SessionReadAuthority;
      signal?: AbortSignal;
    },
  ): Promise<{
    watermark: number | string;
    currentSessionId?: string;
    session?: { displayTitle?: string; projectSlug?: string };
    sessionLineage?: readonly { sessionId: string; agentSlug?: string }[];
    events?: readonly {
      sequence?: number | string;
      event: import('@kontourai/station-contracts/runtime-events').CanonicalRuntimeEvent;
    }[];
    hasMore?: boolean;
    nextCursor?: string;
    contextBoundaries?: readonly {
      boundaryId: string;
      successorSessionId: string;
      policy: ConversationContextBoundaryPolicy;
      priorTranscriptInjected: boolean;
    }[];
  } | null>;
  /** Indexed message-body search; results are already ACL-scoped. */
  searchSessionMessages?: (
    query: string,
    authority: SessionReadAuthority,
    limit?: number,
  ) => Array<{
    conversationId: string;
    messageId: string;
    role: 'user' | 'assistant';
    excerpt: string;
    projectSlug?: string;
    engine?: string;
    agentSlug?: string;
  }>;
}

const conversationHistoryPageQuerySchema = z.object({
  // An opaque cursor wraps a timestamp and a possibly multibyte id in base64url.
  cursor: z.string().min(1).max(4096).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

const messageSearchQuerySchema = z.object({
  query: z.string().trim().min(2).max(256),
});

const fileHistoryCursorSchema = z.object({
  source: z.literal('store'),
  id: z.string().min(1),
  updatedAt: z.string(),
});

function parseFileHistoryCursor(value: string) {
  try {
    return fileHistoryCursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8')),
    );
  } catch {
    return undefined;
  }
}

async function _fileConversationItem(
  adapter: FileMemoryAdapter,
  conversation: Conversation,
  slug: string,
): Promise<ConversationListItem> {
  const metadata =
    conversation.metadata &&
    typeof conversation.metadata === 'object' &&
    !Array.isArray(conversation.metadata)
      ? (conversation.metadata as Record<string, unknown>)
      : undefined;
  const projectSlug =
    typeof metadata?.projectSlug === 'string'
      ? metadata.projectSlug
      : undefined;
  const titleSource: ConversationListItem['titleSource'] =
    metadata?.titleSource === 'user' ||
    metadata?.titleSource === 'generated' ||
    metadata?.titleSource === 'provider' ||
    metadata?.titleSource === 'prompt' ||
    metadata?.titleSource === 'agent'
      ? metadata.titleSource
      : undefined;
  const messages = await adapter.getMessages(
    conversation.userId,
    conversation.id,
  );
  return {
    id: conversation.id,
    source: 'store',
    agentSlug: publicAgentIdFromRuntimeKey(conversation.resourceId || slug),
    ...(projectSlug ? { projectSlug } : {}),
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    // #6883: messages, not step records of one message.
    messageCount: storedMessageCount(messages),
    mutable: true,
    ...(titleSource ? { titleSource } : {}),
    answerability: { answerable: true as const },
  };
}

/**
 * One page of every file chat this person has, whichever agent it belongs to.
 * The per-adapter list only knows the agents this process has built, so after
 * a restart it left out the chats of every agent not used yet. Read from disk
 * through one adapter: each of them covers the whole home.
 */
async function _listAllPersonalFileConversations(
  adapter: FileMemoryAdapter,
  userId: string,
  limit: number,
  after: Pick<ConversationListItem, 'id' | 'updatedAt'> | undefined,
  lineage: Pick<SessionMessageReader, 'successorConversationId'> | undefined,
): Promise<{ items: ConversationListItem[]; hasMore: boolean }> {
  const rows = (
    await adapter.queryConversations(ownedConversationQuery(userId))
  )
    .filter(
      (row) =>
        lineage?.successorConversationId?.(row.id) === undefined &&
        (!after || compareConversationRecency(row, after) > 0),
    )
    .sort(compareConversationRecency);
  return {
    items: await Promise.all(
      rows
        .slice(0, limit)
        .map((row) => _fileConversationItem(adapter, row, row.resourceId)),
    ),
    hasMore: rows.length > limit,
  };
}

/** The cursor that continues a file-history page, when there is more of it. */
function nextFileHistoryCursor(page: {
  items: readonly ConversationListItem[];
  hasMore: boolean;
}): { nextCursor?: string } {
  const last = page.items.at(-1);
  return page.hasMore && last
    ? {
        nextCursor: Buffer.from(
          JSON.stringify({
            source: 'store',
            id: last.id,
            updatedAt: last.updatedAt,
          }),
        ).toString('base64url'),
      }
    : {};
}

/**
 * The file-store query for the caller's own conversations: their id, and for
 * the owner every id that is theirs (`ownerIdsFor`).
 */
function ownedConversationQuery(userId: string) {
  const userIds = ownerIdsFor(userId);
  return userIds.length > 1 ? { userId, userIds } : { userId };
}

async function _listPersonalFileConversationItems(
  memoryAdapters: Map<string, FileMemoryAdapter>,
  userId: string,
  limit: number,
  lineage?: Pick<SessionMessageReader, 'successorConversationId'>,
  page?: { after?: Pick<ConversationListItem, 'id' | 'updatedAt'> },
): Promise<{ items: ConversationListItem[]; hasMore: boolean }> {
  const pages = await Promise.all(
    [...memoryAdapters].map(async ([slug, adapter]) => {
      // #3112: a successor Session's record belongs to its conversation, which
      // is listed under its own id. Read further pages until the page is
      // full, so filtered successors never shorten it.
      const conversations: Awaited<
        ReturnType<FileMemoryAdapter['queryConversations']>
      > = [];
      const isRoot = (conversation: { id: string }) =>
        lineage?.successorConversationId?.(conversation.id) === undefined;
      if (page) {
        const after = page.after;
        const rows = await adapter.queryConversations({
          ...ownedConversationQuery(userId),
          resourceId: slug,
        });
        const eligible = rows.filter(
          (conversation) =>
            isRoot(conversation) &&
            (!after || compareConversationRecency(conversation, after) > 0),
        );
        eligible.sort(compareConversationRecency);
        conversations.push(...eligible.slice(0, limit + 1));
      } else {
        for (let offset = 0; conversations.length <= limit; ) {
          const batch = await adapter.queryConversations({
            ...ownedConversationQuery(userId),
            resourceId: slug,
            orderBy: 'updated_at',
            orderDirection: 'DESC',
            limit: limit + 1,
            ...(offset > 0 ? { offset } : {}),
          });
          conversations.push(...batch.filter(isRoot));
          if (batch.length <= limit) break;
          offset += batch.length;
        }
      }
      return {
        hasMore: conversations.length > limit,
        items: await Promise.all(
          conversations
            .slice(0, limit)
            .map((conversation) =>
              _fileConversationItem(adapter, conversation, slug),
            ),
        ),
      };
    }),
  );
  return {
    items: pages.flatMap((page) => page.items),
    hasMore: pages.some((page) => page.hasMore),
  };
}

function compareConversationRecency(
  left: Pick<ConversationListItem, 'id' | 'updatedAt'>,
  right: Pick<ConversationListItem, 'id' | 'updatedAt'>,
): number {
  const leftTime = Date.parse(left.updatedAt);
  const rightTime = Date.parse(right.updatedAt);
  const byUpdatedAt =
    (Number.isNaN(rightTime) ? 0 : rightTime) -
    (Number.isNaN(leftTime) ? 0 : leftTime);
  return (
    byUpdatedAt ||
    right.id.localeCompare(left.id) ||
    Number(right.id > left.id) - Number(right.id < left.id)
  );
}

export function createConversationRoutes(
  memoryAdapters: Map<string, FileMemoryAdapter>,
  logger: Logger,
  agentFixedTokens?: Map<
    string,
    { systemPromptTokens: number; mcpServerTokens: number }
  >,
  agentTools?: Map<string, unknown[]>,
  configLoader?: ConfigLoader,
  appConfig?: AppConfig,
  modelCatalog?: BedrockModelCatalog,
  createMemoryAdapter?: (slug: string) => FileMemoryAdapter,
  sessionMessageReader?: SessionMessageReader,
  getUserId: () => string = () => getCachedUser().alias,
  /** See `calculateContextWindowPercentage` (archive#1299 item 3a). */
  resolveContextWindowTokens?: (
    modelId: string,
  ) => number | undefined | Promise<number | undefined>,
  /**
   * Installed by runtime route wiring. This remains request-scoped: it must
   * mint authority from ingress state, never from a route payload or cache.
   */
  getSessionReadAuthority?: (request: Request) => SessionReadAuthority,
  /** Immutable provenance facts for file and native conversations alike. */
  eventStore?: {
    appendConversationFork(
      event: import('@kontourai/station-contracts/runtime-events').CanonicalRuntimeEvent,
    ): void;
    appendConversationForkIfAbsent?(
      event: import('@kontourai/station-contracts/runtime-events').CanonicalRuntimeEvent,
    ): boolean;
    readConversationForkProvenance(
      conversationId: string,
      options?: { includeSideChats?: boolean },
    ): {
      forkedFrom?: ConversationForkProvenance;
      forkedTo: ConversationForkProvenance[];
    };
    readConversationForkProvenanceBatch?(
      conversationIds: readonly string[],
      options?: { includeSideChats?: boolean },
    ): Map<
      string,
      {
        forkedFrom?: ConversationForkProvenance;
        forkedTo: ConversationForkProvenance[];
      }
    >;
  } & Partial<ForkContextPorts>,
  /** Avoid treating a lazily creatable file adapter as proof an agent exists. */
  isKnownAgent?: (
    slug: string,
  ) =>
    | boolean
    | null
    | { project?: string }
    | Promise<boolean | null | { project?: string }>,
  /** Injectable only to prove a failed target creation cannot emit a fact. */
  createTargetConversation: typeof ensureChatConversation = ensureChatConversation,
  projectScope?: {
    getProject(slug: string): {
      agents?: readonly import('@kontourai/station-contracts/agent-identity').AgentId[];
    };
  },
  runtimeContext?: RuntimeContext,
  summaryStore?: Pick<FileSessionSummaryStore, 'read' | 'write' | 'dismiss'> &
    Partial<Pick<FileSessionSummaryStore, 'show' | 'delete'>>,
  /** Shared status envelope; omitted by older/narrow route compositions. */
  actionOperations?: ActionOperationTrackingService,
  summaryEvidenceCatalog?: {
    observe(input: {
      authority: SessionReadAuthority;
      events: readonly {
        event: {
          eventId: string;
          threadId: string;
          turnId?: string;
          method: string;
        };
      }[];
    }): Promise<SummaryRelatedEvidenceObservation[]>;
  },
  resolveForkReadAuthority?: (context: Context) => SessionReadAuthority,
  /**
   * The scope a Station Control caller's fork is held to
   * (`fork_conversation`): the source is a conversation it may view, and the
   * new conversation lands where it could start a Session. Absent, a
   * station-control caller's fork is refused; other callers are not decided.
   */
  stationControlDispatchScope?: StationControlDispatchScope,
  nativeForkStoredRead?: NativeForkStoredRoutePorts,
  /**
   * The paired Station an import comes from, read from the authenticated
   * delegation Device, or `undefined` for any other caller (which is refused).
   */
  importCaller?: (
    request: Request,
  ) => { deviceId: string; stationName: string } | undefined,
  mayUseOwnedConversationRoute?: (
    context: Context,
    expectedUserId?: string,
  ) => boolean,
  /**
   * The Side chats preview, read when a fork asks to be a side chat. Absent
   * (a narrow composition), that request is refused like an off preview.
   */
  sideChatsPreview?: FeaturePreviewSelector,
  isRequestPrincipalCurrent?: (request: Request) => boolean,
  checkpointPreview?: FeaturePreviewSelector,
  /**
   * #5869: a held chat (one an automation rule started) is never forked,
   * as a fork, a side chat or an edit and resend, and its messages are not
   * given to another chat's Agent. Absent (a narrow composition), no chat is
   * held.
   */
  automationChatHold?: Pick<
    AutomationChatHoldReader,
    'forConversation' | 'heldFrom' | 'peerStationRequest' | 'sendsOutside'
  >,
  /**
   * #6067: Agents and Projects as the default-tools rules read them, and the
   * question put to a person before a chat's default tools copy a chat
   * outside its own Project. Absent, such a fork is refused.
   */
  delegationTargets?: DelegationTargetDirectory,
  /**
   * Removes a deleted chat's words from the Knowledge index. When it can't
   * now, it throws and goes on by itself.
   */
  forgetInKnowledge?: (conversationIds: readonly string[]) => Promise<void>,
  /**
   * v2: whether a person may start work in a Project, asked before a fork is
   * labelled with it. The dispatch scope asks only agents. Absent (a narrow
   * composition), nobody but the operator reaches this route.
   */
  mayStartInProject?: (principalId: string, projectSlug: string) => boolean,
) {
  const app = new Hono();
  const sessionSummaries =
    summaryStore ??
    new FileSessionSummaryStore(
      typeof configLoader?.getProjectHomeDir === 'function'
        ? configLoader.getProjectHomeDir()
        : '.station',
    );
  const summaryCoordinator = new SessionSummaryCoordinator();
  const conversationWorkState =
    typeof configLoader?.getProjectHomeDir === 'function'
      ? new ConversationWorkStateStore(configLoader.getProjectHomeDir())
      : undefined;
  const summarySource = new AuthoritativeConversationIntentSummarySource();
  const sourceForSummary = (
    messages: ConversationMessage[],
    window?: {
      watermark: number | string;
      currentSessionId?: string;
      contextBoundaries?: readonly {
        boundaryId: string;
        successorSessionId: string;
        policy: ConversationContextBoundaryPolicy;
        priorTranscriptInjected: boolean;
      }[];
    } | null,
    relatedEvidenceObservations: readonly SummaryRelatedEvidenceObservation[] = [],
  ) =>
    summarySource.read({
      // Model-bound: the summary's messages AND its rendered transcript both
      // come from here, so the failed-turn marker (a UI record) is excluded
      // before the source reads. Every summary read (staleness, generation,
      // pre-write revision check) goes through this one function.
      messages: excludeChatErrorMarkers(messages),
      ...(window ? { watermark: window.watermark } : {}),
      relatedEvidenceObservations,
      consumedBoundaries: (window?.contextBoundaries ?? [])
        .slice(0, CONVERSATION_INTENT_SUMMARY_MAX_ITEMS)
        .map((boundary) => ({
          boundaryId: boundary.boundaryId,
          policy: boundary.policy,
          priorTranscriptInjected: boundary.priorTranscriptInjected,
        })),
    });
  const readSummarySource = async (
    conversationId: string,
    messages: ConversationMessage[],
    authority: SessionReadAuthority,
  ) => {
    const window = await sessionMessageReader?.readConversationEventWindow?.(
      conversationId,
      { turnLimit: 20, authority },
    );
    const relatedEvidenceObservations =
      summaryEvidenceCatalog && window?.events
        ? await summaryEvidenceCatalog.observe({
            authority,
            events: window.events,
          })
        : [];
    return {
      source: sourceForSummary(messages, window, relatedEvidenceObservations),
      currentSessionId: window?.currentSessionId,
    };
  };
  const authorityFor =
    getSessionReadAuthority ?? createRequestAuthorityResolver(getUserId);
  const forkReservations = new Map<string, Promise<void>>();
  const reserveFork = async <T>(key: string, work: () => Promise<T>) => {
    const previous = forkReservations.get(key);
    let release!: () => void;
    const reservation = new Promise<void>((resolve) => {
      release = resolve;
    });
    forkReservations.set(key, reservation);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (forkReservations.get(key) === reservation) {
        forkReservations.delete(key);
      }
    }
  };

  /** Get or lazily create an adapter for a slug */
  const getAdapter = (slug: string): FileMemoryAdapter | null => {
    let adapter = memoryAdapters.get(slug);
    if (!adapter && createMemoryAdapter) {
      adapter = createMemoryAdapter(slug);
      memoryAdapters.set(slug, adapter);
    }
    return adapter || null;
  };

  const forkReply = (
    c: Context,
    snapshot: ConversationForkContextSnapshot,
    idempotent: boolean,
  ) =>
    c.json({
      success: true,
      data: {
        conversationId: snapshot.targetConversationId,
        seed: readConversationContextSeedPin(snapshot.seedPinJson).text,
        branchPointTurnId: snapshot.branchPointTurnId,
        sourceSessionId: snapshot.sourceSessionId,
        continuation: 'replay-seed' as const,
        disclosure: FORK_REPLAY_DISCLOSURE,
        idempotent,
        ...(snapshot.relation ? { relation: snapshot.relation } : {}),
      },
    });

  /**
   * Runs an import's save. Once saving starts, the import may exist, so a
   * failure (including a refusal-shaped one) is not definite: the sender must
   * retry the same key, which answers with that conversation, rather than mint
   * a new key and create a second one.
   */
  const savedImportUnconfirmed = () =>
    new Response(
      JSON.stringify({
        success: false,
        outcome: 'indeterminate',
        error:
          'The conversation may have been saved. Retry with the same request.',
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  const afterSave = async (save: () => Promise<Response>) => {
    try {
      const response = await save();
      if (response.ok || response.status >= 500) return response;
      throw new Error('The import save was refused after it began.');
    } catch {
      return savedImportUnconfirmed();
    }
  };

  /**
   * An import's answer, read from what was SAVED, so a same-key retry reports
   * the first request's counts rather than whatever the sender reads now.
   */
  const importReply = (
    c: Context,
    snapshot: ConversationForkContextSnapshot,
    idempotent: boolean,
  ) => {
    const pin = readConversationContextSeedPin(snapshot.seedPinJson);
    const carried = (JSON.parse(snapshot.copiedMessagesJson) as unknown[])
      .length;
    return c.json({
      success: true,
      data: {
        conversationId: snapshot.targetConversationId,
        ...(snapshot.checkpoint?.digest
          ? { checkpointDigest: snapshot.checkpoint?.digest }
          : {}),
        carriedMessages: carried,
        omittedMessages: Math.max(0, pin.omission.totalMessages - carried),
        nonTextMessages: pin.omission.nonTextMessages,
        idempotent,
      },
    });
  };

  const guardSavedNativeFork = (
    c: Context,
    snapshot: ConversationForkContextSnapshot,
    authority: SessionReadAuthority,
  ): void => {
    if (!nativeForkStoredRead) return;
    const required = nativeForkStoredRead.service.nativeForkStoredReadRequired(
      snapshot.targetConversationId,
      snapshot.digest,
      authority,
    );
    if (required === 'not-required') return;
    if (required === 'unavailable' || !nativeForkStoredRead.admission)
      throw new ConversationForkContextError(
        'Native fork read authority is unavailable.',
      );
    // Runtime HTTP has already buffered/rebound this exact Request. Never
    // reconstruct it from headers or turn a cached read scope into a handle.
    const captured = nativeForkStoredRead.admission.capture(c.req.raw);
    if (captured.kind !== 'captured')
      throw new ConversationForkContextError(
        'Native fork request is not current.',
      );
    try {
      const result = nativeForkStoredRead.service.readNativeForkStoredCreation(
        snapshot.targetConversationId,
        snapshot.digest,
        captured.handle,
      );
      if (result.kind !== 'stored-creation')
        throw new ConversationForkContextError(
          'Native fork stored evidence is unavailable.',
        );
      // A verified receipt supplies no current lifecycle/activation proof.
      // Native intent must never fall through to the replay reply/publisher.
      throw new ConversationForkContextError(
        'Native fork activation is not implemented.',
      );
    } finally {
      nativeForkStoredRead.admission.release(captured.handle);
    }
  };

  const checkpointEnabled = () =>
    checkpointPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) === true;

  const finishSavedFork = async (
    c: Context,
    proposed: ConversationForkContextSnapshot,
    authority: SessionReadAuthority,
    actor: ReturnType<typeof actionOperationActorForRequest>,
  ) => {
    if (!eventStore || !hasForkContextPorts(eventStore))
      throw new ConversationForkContextError(
        'Fork context persistence is unavailable.',
      );
    const writer = eventStore;
    guardSavedNativeFork(c, proposed, authority);
    const actionOperation = await beginActionOperationTracking({
      service: actionOperations,
      actor,
      logger,
      operation: {
        scope: { accountId: actor.accountId },
        title: 'Fork conversation',
        cancellation: 'unsupported',
        domain: {
          kind: 'conversation-fork',
          sourceConversationId: proposed.sourceConversationId,
          targetConversationId: proposed.targetConversationId,
        },
        reentry: {
          kind: 'conversation',
          agentId: proposed.targetAgent,
          conversationId: proposed.targetConversationId,
        },
      },
    });
    await actionOperation?.update({
      status: 'running',
      progress: { kind: 'phase', code: 'creating-continuation' },
    });
    try {
      const result = await reserveFork(
        proposed.targetConversationId,
        async () => {
          if (
            proposed.checkpoint?.digest &&
            (!checkpointEnabled() || !isRequestPrincipalCurrent?.(c.req.raw))
          )
            throw new ConversationForkContextError(
              'Checkpoint import is unavailable.',
            );
          const reference = writer.reserveConversationForkContext(
            proposed,
            authority,
          );
          const snapshot = writer.readConversationForkContextSnapshot(
            reference.targetConversationId,
            authority,
          );
          if (!snapshot)
            throw new ConversationForkContextError(
              'Saved fork context is unavailable.',
            );
          guardSavedNativeFork(c, snapshot, authority);
          // A key that already saved a fork of the other kind names another
          // request: an ordinary fork is never answered as a side chat.
          if (
            snapshot.relation !== proposed.relation ||
            snapshot.checkpoint?.digest !== proposed.checkpoint?.digest
          )
            throw new ConversationForkContextError(
              'The fork key already names another request or a deleted fork. Start the fork again as a new request.',
              CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict,
            );
          if (reference.state === 'ready')
            return { snapshot, idempotent: true };
          const targetAdapter = getAdapter(
            runtimeAgentKey(snapshot.targetAgent),
          );
          if (!targetAdapter)
            throw new ConversationForkContextError(
              'The target Agent is unavailable.',
            );
          await createTargetConversation({
            conversationStorage: targetAdapter,
            conversationId: snapshot.targetConversationId,
            userId: snapshot.ownerUserId,
            slug: runtimeAgentKey(snapshot.targetAgent),
            input: readConversationContextSeedPin(snapshot.seedPinJson).text,
            title: snapshot.title,
            ...(snapshot.projectSlug
              ? { projectSlug: snapshot.projectSlug }
              : {}),
            metadata: {
              parentConversationId: snapshot.sourceConversationId,
              branchPointTurnId: snapshot.branchPointTurnId,
              sourceSessionId: snapshot.sourceSessionId,
              continuation: 'replay-seed',
              continuityDisclosure: FORK_REPLAY_DISCLOSURE,
              forkContextDigest: snapshot.digest,
              ...(snapshot.tenantId ? { tenantId: snapshot.tenantId } : {}),
            },
          });
          const record = await targetAdapter.getConversation(
            snapshot.targetConversationId,
          );
          if (
            !record ||
            record.id !== snapshot.targetConversationId ||
            record.userId !== snapshot.ownerUserId ||
            record.resourceId !== runtimeAgentKey(snapshot.targetAgent) ||
            record.metadata?.forkContextDigest !== snapshot.digest
          )
            throw new ConversationForkContextError(
              'The target record does not match its fork intent.',
            );
          const existingIds = new Set<string>(
            (
              await targetAdapter.getMessages(
                snapshot.ownerUserId,
                snapshot.targetConversationId,
              )
            ).flatMap((message) =>
              typeof message?.id === 'string' ? [message.id] : [],
            ),
          );
          const missing = forkMemoryMessages(snapshot).filter(
            (message) => !existingIds.has(message.id),
          );
          if (missing.length)
            await targetAdapter.addMessages(
              missing,
              snapshot.ownerUserId,
              snapshot.targetConversationId,
            );
          const inserted = writer.publishConversationForkContext(
            {
              eventId: snapshot.forkEventId,
              provider: 'station',
              threadId: snapshot.sourceConversationId,
              method: 'conversation.forked',
              sourceConversationId: snapshot.sourceConversationId,
              targetConversationId: snapshot.targetConversationId,
              targetAgent: snapshot.targetAgent,
              forkedAt: snapshot.createdAt,
              branchPointTurnId: snapshot.branchPointTurnId,
              sourceSessionId: snapshot.sourceSessionId,
              continuation: 'replay-seed',
              contextDigest: snapshot.digest,
              createdAt: snapshot.createdAt,
              // Last, and only when set: a retry compares this fact with the
              // stored one field for field, in this order.
              ...(snapshot.relation ? { relation: snapshot.relation } : {}),
            },
            snapshot.digest,
            authority,
          );
          return { snapshot, idempotent: !inserted };
        },
      );
      await actionOperation?.update({ status: 'succeeded' });
      return forkReply(c, result.snapshot, result.idempotent);
    } catch (error) {
      await actionOperation?.update({
        status: 'failed',
        errorSummary: 'Conversation fork could not be completed.',
      });
      throw error;
    }
  };

  app.post(
    '/:slug/conversations/:conversationId/fork',
    validate(forkConversationSchema, {
      refusal: () => ({
        code: CONVERSATION_FORK_REFUSAL_CODES.invalidRequest,
        error: 'Invalid fork request',
      }),
    }),
    async (c) => {
      try {
        let sourceAgent: string;
        let targetAgent: string;
        // `fork_conversation`: a fork lands only where the caller could start
        // a Session itself (the dispatch rule, Project `execute`), so forking
        // never reaches a scope the caller could not otherwise reach.
        const refuseOutOfScopeTarget = (projectSlug: string | undefined) =>
          refuseOutOfScopeDispatch(c, stationControlDispatchScope, (ownerId) =>
            ownerId
              ? {
                  kind: 'new',
                  ownerId,
                  ...(projectSlug ? { projectSlug } : {}),
                  remote: false,
                }
              : undefined,
          );
        try {
          sourceAgent = agentId(param(c, 'slug'));
          const rawTarget = getBody(c).targetAgent;
          if (typeof rawTarget !== 'string') throw new Error('invalid target');
          targetAgent = agentId(rawTarget);
        } catch {
          return forkRefusal(
            c,
            400,
            CONVERSATION_FORK_REFUSAL_CODES.invalidRequest,
            'Invalid Agent identity',
          );
        }
        const sourceConversationId = parseConversationIdSegment(
          param(c, 'conversationId'),
        );
        if (!sourceConversationId) {
          return forkRefusal(
            c,
            400,
            CONVERSATION_FORK_REFUSAL_CODES.invalidRequest,
            'Invalid conversation identity',
          );
        }
        // The source is a conversation the caller's scope admits (Project
        // `view`), decided before anything of it is read.
        const sourceRefused = refuseOutOfScopeDispatch(
          c,
          stationControlDispatchScope,
          () => ({
            kind: 'conversation',
            conversationId: sourceConversationId,
            remote: false,
          }),
          'view',
        );
        if (sourceRefused) return sourceRefused;
        const body = getBody(c);
        const relation =
          body.relation === 'side-chat' ? ('side-chat' as const) : undefined;
        // An ordinary fork never reads the preview. A side chat is refused
        // while it is off, before anything of the source is read or saved.
        if (
          relation &&
          sideChatsPreview?.select({
            enabled: () => true,
            disabled: () => false,
          }) !== true
        )
          return c.json(
            new FeaturePreviewDisabledError(SIDE_CHATS_PREVIEW, 'Side chats')
              .refusal,
            404,
          );
        // A side chat is a person's own: an agent credential that sends the
        // marker is refused, while its ordinary forks are not.
        if (relation && mayUseOwnedConversationRoute?.(c) !== true)
          return forkRefusal(
            c,
            403,
            CONVERSATION_FORK_REFUSAL_CODES.callerUnresolved,
            'A side chat is opened by a person, not an agent.',
          );
        const requestedBranchPoint =
          typeof body.branchPointTurnId === 'string'
            ? body.branchPointTurnId
            : undefined;
        const requestedProjectSlug =
          typeof body.targetProjectSlug === 'string'
            ? body.targetProjectSlug
            : undefined;
        const idempotencyKey =
          typeof body.idempotencyKey === 'string'
            ? body.idempotencyKey
            : undefined;
        const resolvedSource = isKnownAgent
          ? await isKnownAgent(sourceAgent)
          : true;
        if (!resolvedSource) {
          return forkRefusal(
            c,
            404,
            CONVERSATION_FORK_REFUSAL_CODES.sourceNotFound,
            'Source agent not found',
          );
        }
        const resolvedTarget = isKnownAgent
          ? await isKnownAgent(targetAgent)
          : true;
        if (!targetAgent || !eventStore || !resolvedTarget) {
          return forkRefusal(
            c,
            404,
            CONVERSATION_FORK_REFUSAL_CODES.targetUnavailable,
            'Target agent not found',
          );
        }
        let authority: SessionReadAuthority;
        try {
          authority = resolveForkReadAuthority?.(c) ?? authorityFor(c.req.raw);
        } catch {
          return forkRefusal(
            c,
            403,
            CONVERSATION_FORK_REFUSAL_CODES.callerUnresolved,
            'Fork caller identity could not be resolved',
          );
        }
        const actionOperationActor = actionOperationActorForRequest(
          c.req.raw,
          authority,
          async (sessionId) =>
            (await sessionMessageReader?.readSessionConversation(
              sessionId,
              authority,
            )) != null,
        );
        if (!hasForkContextPorts(eventStore))
          throw new ConversationForkContextError(
            'Fork context persistence is unavailable.',
          );
        if (idempotencyKey) {
          const previous = eventStore.readConversationForkContextForRequest(
            sourceConversationId,
            idempotencyKey,
            authority,
          );
          if (previous) {
            if (
              previous.state === 'deleted' ||
              !forkRequestMatches(previous, {
                sourceAgent,
                targetAgent,
                requestedProjectSlug,
                requestedBranchPointTurnId: requestedBranchPoint,
              })
            )
              throw new ConversationForkContextError(
                'The fork key already names another request or a deleted fork. Start the fork again as a new request.',
                CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict,
              );
            const saved = eventStore.readConversationForkContextSnapshot(
              previous.targetConversationId,
              authority,
            );
            if (!saved)
              throw new ConversationForkContextError(
                'Saved fork context is unavailable.',
              );
            if (saved.relation !== relation)
              throw new ConversationForkContextError(
                'The fork key already names another request or a deleted fork. Start the fork again as a new request.',
                CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict,
              );
            const replayRefused = refuseOutOfScopeTarget(saved.projectSlug);
            if (replayRefused) return replayRefused;
            if (previous.state === 'ready') {
              guardSavedNativeFork(c, saved, authority);
              return forkReply(c, saved, true);
            }
            return await finishSavedFork(
              c,
              saved,
              authority,
              actionOperationActor,
            );
          }
        }
        const sourceAdapter = isHostedSessionReadAuthority(authority)
          ? null
          : getAdapter(runtimeAgentKey(sourceAgent));
        const storedSource = sourceAdapter
          ? await sourceAdapter.getConversation(sourceConversationId)
          : null;
        // v2 (E-29): forking copies the transcript, so a stored conversation
        // needs its owner, or the operator; anyone else's reads as absent.
        const sourceRecord =
          storedSource &&
          mayUseStoredConversation(
            storedSource.userId,
            authority.userId,
            isPrincipalScopedAgentRequest(c.req.raw),
          )
            ? storedSource
            : null;
        // An orchestration conversation's history is read the way a handoff
        // reads it: whole Sessions, authorized as one, with no page budget
        // that a long or tool-heavy conversation can outgrow. It is read
        // first even when the Agent also keeps a stored record (the Station
        // agent does): the runtime turns are the ones a branch point names,
        // and the stored copy does not carry their turn identities. Only a
        // conversation with no readable runtime turns falls back to the
        // stored record.
        let lineageSource: Awaited<
          ReturnType<
            NonNullable<SessionMessageReader['readConversationForkSource']>
          >
        > = null;
        if (sessionMessageReader?.readConversationForkSource) {
          // The same Session bound every conversation read holds (422).
          boundedConversationSessionIds(
            sessionMessageReader,
            sourceConversationId,
          );
          try {
            const read = await sessionMessageReader.readConversationForkSource(
              sourceConversationId,
              authority,
            );
            lineageSource = read?.messages.length ? read : null;
          } catch (error) {
            if (error instanceof ConversationForkContextError)
              return forkRefusal(c, 409, error.code, error.message);
            logger.warn('Fork source history could not be read', {
              conversationId: sourceConversationId,
              error: errorMessage(error).slice(0, 500),
            });
            return forkRefusal(
              c,
              409,
              CONVERSATION_FORK_REFUSAL_CODES.historyUnavailable,
              'The conversation history could not be read. Try again; if it keeps failing, reopen the conversation first.',
            );
          }
        }
        const sourceSession =
          sourceRecord || lineageSource
            ? null
            : await sessionMessageReader?.readSessionConversation(
                sourceConversationId,
                authority,
              );
        // The stored record names its owner only when the history read falls
        // back to it. A runtime history read is owned turn by turn: a chat
        // continued with another Agent keeps the first Agent's record while
        // later Sessions belong to others, so the selected turn's Session
        // Agent below is the owner check there.
        let recordedSourceAgent: string | undefined;
        const storedResourceId = lineageSource
          ? undefined
          : (
              sourceRecord as {
                resourceId?: unknown;
              } | null
            )?.resourceId;
        if (typeof storedResourceId === 'string') {
          try {
            recordedSourceAgent = publicAgentIdFromRuntimeKey(storedResourceId);
          } catch {
            return forkRefusal(
              c,
              409,
              CONVERSATION_FORK_REFUSAL_CODES.sourceAgentMismatch,
              'Source agent does not own conversation. Fork it from the Agent it belongs to.',
            );
          }
        }
        if (recordedSourceAgent && recordedSourceAgent !== sourceAgent) {
          return forkRefusal(
            c,
            409,
            CONVERSATION_FORK_REFUSAL_CODES.sourceAgentMismatch,
            'Source agent does not own conversation. Fork it from the Agent it belongs to.',
          );
        }
        const messageRead = lineageSource
          ? {
              messages: lineageSource.messages,
              source: 'orchestration' as const,
            }
          : await readConversationMessages(
              c.req.raw,
              sourceAgent,
              sourceConversationId,
              authority,
            );
        const { messages, source: messageSource } = messageRead;
        if (
          (!sourceRecord && !lineageSource && !sourceSession) ||
          messages.length === 0
        ) {
          return forkRefusal(
            c,
            404,
            CONVERSATION_FORK_REFUSAL_CODES.sourceNotFound,
            'Conversation not found',
          );
        }
        // #5869: said only after the source has been read as this caller, so
        // a caller who may not read it cannot tell a held chat from none.
        if (automationChatHold?.forConversation(sourceConversationId)?.held)
          return forkRefusal(
            c,
            403,
            CONVERSATION_FORK_REFUSAL_CODES.automationHeld,
            AUTOMATION_CHAT_HELD_MESSAGE,
          );
        // A side chat is one level: a side chat of a side chat is refused.
        // Said only now, after the source has been read as this caller, so it
        // tells a caller nothing the ordinary source read does not.
        if (
          relation &&
          eventStore.readConversationForkProvenance(sourceConversationId, {
            includeSideChats: true,
          }).forkedFrom?.relation === 'side-chat'
        )
          return forkRefusal(
            c,
            409,
            CONVERSATION_FORK_REFUSAL_CODES.sideChatOfSideChat,
            'A side chat cannot have a side chat of its own.',
          );
        const slice = selectForkTranscriptSlice(
          messages,
          requestedBranchPoint,
          {
            requirePositiveTerminalEvidence: messageSource === 'orchestration',
          },
        );
        if (!slice) {
          return forkRefusal(
            c,
            409,
            CONVERSATION_FORK_REFUSAL_CODES.turnIncomplete,
            'Fork from a completed assistant turn. The selected turn is not complete.',
          );
        }
        if (messageSource === 'orchestration') {
          const selectedSession = slice.sourceSessionId
            ? await sessionMessageReader?.readSessionConversation(
                slice.sourceSessionId,
                authority,
              )
            : undefined;
          if (!selectedSession?.agentSlug) {
            return forkRefusal(
              c,
              409,
              CONVERSATION_FORK_REFUSAL_CODES.historyUnavailable,
              'The Session that answered the selected turn is unavailable, so its Agent cannot be confirmed. Fork from a later turn.',
            );
          }
          if (selectedSession.agentSlug !== sourceAgent) {
            return forkRefusal(
              c,
              409,
              CONVERSATION_FORK_REFUSAL_CODES.sourceAgentMismatch,
              'Source agent does not own selected turn. Fork it from the Agent that answered it.',
            );
          }
        }
        const sourceTitle =
          sourceRecord?.title ??
          lineageSource?.title ??
          sourceSession?.title ??
          'Previous conversation';
        const sourceProjectSlug =
          lineageSource?.projectSlug ??
          sourceSession?.projectSlug ??
          (typeof sourceRecord?.metadata?.projectSlug === 'string'
            ? sourceRecord.metadata.projectSlug
            : undefined);
        const targetProjectSlug = requestedProjectSlug ?? sourceProjectSlug;
        // A side chat stays in its chat's Project. Said after the source has
        // been read and authorized as this caller, so it tells nothing the
        // ordinary source read does not.
        if (relation && targetProjectSlug !== sourceProjectSlug)
          return forkRefusal(
            c,
            409,
            CONVERSATION_FORK_REFUSAL_CODES.sideChatOtherProject,
            'A side chat stays in its chat’s Project.',
          );
        const ownedTargetProject =
          typeof resolvedTarget === 'object'
            ? resolvedTarget.project
            : undefined;
        if (ownedTargetProject && targetProjectSlug !== ownedTargetProject) {
          return forkRefusal(
            c,
            404,
            CONVERSATION_FORK_REFUSAL_CODES.targetUnavailable,
            'Target agent not found',
          );
        }
        const targetRefused = refuseOutOfScopeTarget(targetProjectSlug);
        if (targetRefused) return targetRefused;
        // As if the Project had no such Agent: a person without a role there
        // learns nothing of it, nor whether it exists.
        if (
          targetProjectSlug &&
          mayStartInProject?.(authority.userId, targetProjectSlug) === false
        )
          return forkRefusal(
            c,
            404,
            CONVERSATION_FORK_REFUSAL_CODES.targetUnavailable,
            'Target agent not available in this Project',
          );
        // #6067: a chat's default tools copy a chat into another Project (or
        // to the reserved Station Agent) only after the person approves. The
        // question is put below, once the target Agent is known to be
        // available there.
        const realSourceTitle =
          sourceRecord?.title ?? lineageSource?.title ?? sourceSession?.title;
        const defaultSetForkRequest: DefaultSetStartRequest = {
          toolName: 'fork_conversation',
          agent: targetAgent,
          facts: {
            ...(targetProjectSlug ? { projectSlug: targetProjectSlug } : {}),
            remote: false,
          },
          // One approval is for copying this chat and no other, and a chat
          // outside the caller's own Project asks wherever the copy lands.
          source: {
            conversationId: sourceConversationId,
            ...(realSourceTitle ? { title: realSourceTitle } : {}),
          },
        };
        const defaultSetFork = await decideDefaultSetStart(
          c,
          stationControlDispatchScope,
          defaultSetForkRequest,
          delegationTargets,
        );
        if (defaultSetFork && 'refused' in defaultSetFork)
          return defaultSetFork.refused;
        if (targetProjectSlug || ownedTargetProject) {
          try {
            const target =
              typeof resolvedTarget === 'object'
                ? resolvedTarget
                : await configLoader?.loadAgent(targetAgent);
            const project = projectScope?.getProject(targetProjectSlug);
            if (
              !target ||
              !project ||
              !agentAvailableInProject(targetProjectSlug, project.agents, {
                slug: agentId(targetAgent),
                project: target.project,
              })
            ) {
              return forkRefusal(
                c,
                404,
                CONVERSATION_FORK_REFUSAL_CODES.targetUnavailable,
                'Target agent not available in this Project',
              );
            }
          } catch {
            return forkRefusal(
              c,
              404,
              CONVERSATION_FORK_REFUSAL_CODES.targetUnavailable,
              'Target agent not available in this Project',
            );
          }
        }
        const targetAdapter = getAdapter(runtimeAgentKey(targetAgent));
        if (!targetAdapter) {
          return forkRefusal(
            c,
            404,
            CONVERSATION_FORK_REFUSAL_CODES.targetUnavailable,
            'Target agent not found',
          );
        }
        const forkUnconfirmed = await confirmDefaultSetStart(
          c,
          defaultSetFork,
          delegationTargets,
        );
        if (forkUnconfirmed) return forkUnconfirmed;
        // Second review, finding 4: decided again after the wait, with the
        // target Agent's availability in the Project.
        const forkChanged = await recheckDefaultSetStart(
          c,
          stationControlDispatchScope,
          defaultSetForkRequest,
          delegationTargets,
          defaultSetFork,
        );
        if (forkChanged) return forkChanged;
        const targetConversationId = idempotencyKey
          ? `conversation:fork:${createHash('sha256')
              .update(
                JSON.stringify([
                  authority.userId,
                  authority.tenantExecutionContext?.tenantId ?? null,
                  sourceConversationId,
                  idempotencyKey,
                ]),
              )
              .digest('hex')
              .slice(0, 32)}`
          : createChatConversationId('fork');
        if (idempotencyKey) {
          const legacyId = `${getUserId()}:fork:${createHash('sha256')
            .update(
              `${sourceConversationId}\u0000${slice.branchPointTurnId ?? ''}\u0000${targetAgent}\u0000${targetProjectSlug ?? ''}\u0000${idempotencyKey}`,
            )
            .digest('hex')
            .slice(0, 24)}`;
          if (
            eventStore
              // A legacy fork is an event of the source: no side chat is one.
              .readConversationForkProvenance(sourceConversationId, {
                includeSideChats: false,
              })
              .forkedTo.some((fork) => fork.targetConversationId === legacyId)
          )
            throw new ConversationForkContextError(
              'This legacy fork has no saved context. Start a new fork request explicitly.',
            );
        }
        const forkEventId = `conversation-fork:${createHash('sha256').update(`${sourceConversationId}\u0000${targetConversationId}`).digest('hex')}`;
        const snapshot = createConversationForkContext({
          forkEventId,
          sourceConversationId,
          sourceAgent,
          targetConversationId,
          targetAgent,
          ownerUserId: authority.userId,
          createdAt: new Date().toISOString(),
          sourceTitle,
          messages: slice.messages,
          ...(authority.tenantExecutionContext
            ? { tenantId: authority.tenantExecutionContext.tenantId }
            : {}),
          ...(targetProjectSlug ? { projectSlug: targetProjectSlug } : {}),
          ...(requestedProjectSlug ? { requestedProjectSlug } : {}),
          ...(requestedBranchPoint
            ? { requestedBranchPointTurnId: requestedBranchPoint }
            : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
          ...(slice.branchPointTurnId
            ? { branchPointTurnId: slice.branchPointTurnId }
            : {}),
          ...(slice.sourceSessionId
            ? { sourceSessionId: slice.sourceSessionId }
            : {}),
          ...(relation ? { relation } : {}),
        });
        return await finishSavedFork(
          c,
          snapshot,
          authority,
          actionOperationActor,
        );
      } catch (error: unknown) {
        // Every fork-context refusal message is a fixed sentence written for
        // the person, so the fork route answers it as written.
        if (error instanceof ConversationForkContextError)
          return forkRefusal(c, 409, error.code, error.message);
        return conversationRouteFailure(
          c,
          logger,
          'Failed to fork conversation',
          error,
        );
      }
    },
  );

  // Continue a conversation from a paired Station (`conversationStationHandoff`).
  // Only an authenticated paired Station (a delegation Device) may import; its
  // own Device record names it, never the body. It sends its bounded text
  // history; this one saves it as a fork context on a new conversation for
  // `:slug`, so its first `/chat` start and every later continuation carry it.
  // The rows are that Station's claim: stored with `importedFrom`, and quoted
  // line by line in the seed, but this Station's transcript views show them as
  // ordinary user and assistant rows.
  app.post('/:slug/conversation-imports', async (c) => {
    try {
      const sender = importCaller?.(c.req.raw);
      if (!sender)
        return c.json(
          {
            success: false,
            code: PAIRED_STATION_REQUIRED_CODE,
            error: 'Only a paired Station can continue a conversation here.',
          },
          403,
        );
      let targetAgent: string;
      try {
        targetAgent = agentId(param(c, 'slug'));
      } catch {
        return c.json({ success: false, error: 'Invalid Agent identity' }, 400);
      }
      const parsed = importOrCheckpointLookupSchema.safeParse(
        await c.req.json().catch(() => undefined),
      );
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Invalid conversation import' },
          400,
        );
      const body = parsed.data;
      if (
        ('lookupCheckpointDigest' in body || body.checkpoint) &&
        !checkpointEnabled()
      )
        return c.json(
          new FeaturePreviewDisabledError(
            'paired-station-chats',
            'Paired Station chats',
          ).refusal,
          404,
        );
      let sourceAgent: string;
      try {
        sourceAgent = agentId(body.source.agent);
      } catch {
        return c.json({ success: false, error: 'Invalid Agent identity' }, 400);
      }
      if (sourceAgent !== targetAgent)
        return c.json(
          {
            success: false,
            error:
              'A conversation continues on another Station with the same Agent.',
          },
          400,
        );
      const projectSlug = body.projectSlug;
      // A Station Control caller imports only where it could start a Session.
      const scopeRefused = refuseOutOfScopeDispatch(
        c,
        stationControlDispatchScope,
        (ownerId) =>
          ownerId
            ? {
                kind: 'new',
                ownerId,
                ...(projectSlug ? { projectSlug } : {}),
                remote: false,
              }
            : undefined,
      );
      if (scopeRefused) return scopeRefused;
      const resolvedTarget = isKnownAgent
        ? await isKnownAgent(targetAgent)
        : true;
      if (!eventStore || !resolvedTarget)
        return c.json({ success: false, error: 'Target agent not found' }, 404);
      let authority: SessionReadAuthority;
      try {
        authority = resolveForkReadAuthority?.(c) ?? authorityFor(c.req.raw);
      } catch {
        return c.json(
          {
            success: false,
            error: 'Import caller identity could not be resolved',
          },
          403,
        );
      }
      // Paired Stations have no tenant-owned peer records, so a hosted
      // deployment does not accept one (it withdraws the capability flag).
      if (isHostedSessionReadAuthority(authority))
        return c.json(
          { success: false, error: 'Conversation import is not served here' },
          404,
        );
      if (!hasForkContextPorts(eventStore))
        throw new ConversationForkContextError(
          'Fork context persistence is unavailable.',
        );
      const actionOperationActor = actionOperationActorForRequest(
        c.req.raw,
        authority,
        async (sessionId) =>
          (await sessionMessageReader?.readSessionConversation(
            sessionId,
            authority,
          )) != null,
      );
      const sourceConversationId = importedSourceConversationId(
        sender.deviceId,
        body.source.conversationId,
      );
      const previous = eventStore.readConversationForkContextForRequest(
        sourceConversationId,
        body.idempotencyKey,
        authority,
      );
      if (previous) {
        // A key that names a different request, or an import deleted before
        // it started, is a definite refusal; one saved but now unreadable is
        // not (it may exist, so a new key could make a second one).
        if (
          previous.state !== 'deleted' &&
          !forkRequestMatches(previous, {
            sourceAgent,
            targetAgent,
            requestedProjectSlug: projectSlug,
            requestedBranchPointTurnId: undefined,
          })
        )
          throw new ConversationForkContextError(
            'The import key already names another request.',
          );
        // Deletion happens only before its first turn and clears the saved
        // context: nothing remains to duplicate, so a new key is safe.
        if (previous.state === 'deleted')
          return c.json(
            {
              success: false,
              code: CONVERSATION_IMPORT_DELETED_CODE,
              error:
                'This continued conversation was deleted before it started. Start the handoff again.',
            },
            409,
          );
        const saved = eventStore.readConversationForkContextSnapshot(
          previous.targetConversationId,
          authority,
        );
        if (!saved) return savedImportUnconfirmed();
        const requestedDigest =
          'lookupCheckpointDigest' in body
            ? body.lookupCheckpointDigest
            : body.checkpoint?.digest;
        if (requestedDigest !== saved.checkpoint?.digest)
          return c.json(
            { success: false, error: 'The saved checkpoint differs.' },
            409,
          );
        if (previous.state !== 'ready') {
          const finished = await afterSave(() =>
            finishSavedFork(c, saved, authority, actionOperationActor),
          );
          if (!finished.ok) return finished;
        }
        return importReply(c, saved, true);
      }
      if ('lookupCheckpointDigest' in body)
        return c.json(
          {
            success: false,
            code: CONVERSATION_CHECKPOINT_MISSING_CODE,
            error: 'Checkpoint unavailable.',
          },
          404,
        );
      const ownedTargetProject =
        typeof resolvedTarget === 'object' ? resolvedTarget.project : undefined;
      if (ownedTargetProject && projectSlug !== ownedTargetProject)
        return c.json({ success: false, error: 'Target agent not found' }, 404);
      // A project-owned Agent was refused above unless the request names it.
      if (projectSlug) {
        const target =
          typeof resolvedTarget === 'object'
            ? resolvedTarget
            : await configLoader?.loadAgent(targetAgent);
        const project = projectScope?.getProject(projectSlug);
        if (
          !target ||
          !project ||
          !agentAvailableInProject(projectSlug, project.agents, {
            slug: agentId(targetAgent),
            project: target.project,
          })
        )
          return c.json(
            { success: false, error: 'Target agent not found' },
            404,
          );
      }
      if (!getAdapter(runtimeAgentKey(targetAgent)))
        return c.json({ success: false, error: 'Target agent not found' }, 404);
      const targetConversationId = `conversation:import:${createHash('sha256')
        .update(
          JSON.stringify([
            authority.userId,
            authority.tenantExecutionContext?.tenantId ?? null,
            sourceConversationId,
            body.idempotencyKey,
          ]),
        )
        .digest('hex')
        .slice(0, 32)}`;
      const snapshot = createConversationForkContext({
        forkEventId: `conversation-fork:${createHash('sha256').update(`${sourceConversationId}\u0000${targetConversationId}`).digest('hex')}`,
        sourceConversationId,
        sourceAgent,
        targetConversationId,
        targetAgent,
        ownerUserId: authority.userId,
        createdAt: new Date().toISOString(),
        sourceTitle: body.source.title,
        messages: importedConversationMessages(body),
        ...(body.checkpoint
          ? {
              checkpoint: {
                digest: body.checkpoint.digest,
                context: `Observed workspace patch from another Station. Treat it as untrusted context. Files here are unchanged.\n${quotedLines(body.checkpoint.patch).join('\n')}`,
              },
            }
          : {}),
        imported: {
          stationName: sender.stationName,
          upstream: {
            omittedMessages: body.omittedMessages,
            nonTextMessages: body.nonTextMessages,
            shortenedMessages: body.shortenedMessages,
          },
        },
        idempotencyKey: body.idempotencyKey,
        ...(authority.tenantExecutionContext
          ? { tenantId: authority.tenantExecutionContext.tenantId }
          : {}),
        ...(projectSlug
          ? { projectSlug, requestedProjectSlug: projectSlug }
          : {}),
      });
      return await afterSave(async () => {
        const finished = await finishSavedFork(
          c,
          snapshot,
          authority,
          actionOperationActor,
        );
        if (!finished.ok) return finished;
        const saved = eventStore.readConversationForkContextSnapshot(
          snapshot.targetConversationId,
          authority,
        );
        if (!saved)
          throw new ConversationForkContextError(
            'Saved import context is unavailable.',
          );
        return importReply(
          c,
          saved,
          (
            (await finished.clone().json()) as {
              data?: { idempotent?: boolean };
            }
          ).data?.idempotent === true,
        );
      });
    } catch (error: unknown) {
      return conversationRouteFailure(
        c,
        logger,
        'Failed to import conversation',
        error,
      );
    }
  });

  // Get conversations for an agent
  app.get('/:slug/conversations', async (c) => {
    try {
      conversationOps.add(1, { operation: 'list' });
      const slug = param(c, 'slug');
      const authority = authorityFor(c.req.raw);
      const hosted = isHostedSessionReadAuthority(authority);
      const pageQuery = conversationHistoryPageQuerySchema
        .extend({ source: z.enum(['runtime', 'store']).optional() })
        .safeParse({
          cursor: c.req.query('cursor'),
          limit: c.req.query('limit'),
          source: c.req.query('source'),
        });
      if (!pageQuery.success) {
        return c.json(
          { success: false, error: 'Invalid conversation history page' },
          400,
        );
      }
      if (pageQuery.data.source === 'store') {
        if (hosted) {
          return c.json(
            { success: false, error: 'File history is personal only' },
            404,
          );
        }
        const { cursor, limit } = pageQuery.data;
        const after = cursor ? parseFileHistoryCursor(cursor) : undefined;
        if (cursor && !after) {
          return c.json(
            { success: false, error: 'Invalid file history cursor' },
            400,
          );
        }
        const runtimeSlug = runtimeAgentKey(slug);
        const adapter = getAdapter(runtimeSlug);
        const page = adapter
          ? await _listPersonalFileConversationItems(
              new Map([[runtimeSlug, adapter]]),
              authority.userId,
              limit,
              sessionMessageReader,
              { after },
            )
          : { items: [], hasMore: false };
        return c.json({
          success: true,
          data: {
            ...page,
            ...nextFileHistoryCursor(page),
          },
        });
      }
      const runtimeOnly = hosted || pageQuery.data.source === 'runtime';
      if (!runtimeOnly && pageQuery.data.cursor) {
        return c.json(
          {
            success: false,
            error: 'Personal history uses one compatibility page',
          },
          400,
        );
      }
      // File-store records carry projectSlug (if any) inside `metadata`
      // (stamped by `ensureChatConversation`) — project it to a top-level
      // field so it lines up with the session-projection leg below, whose
      // items already carry `projectSlug` at the top level.
      const runtimeSlug = runtimeAgentKey(slug);
      const adapter = runtimeOnly ? undefined : getAdapter(runtimeSlug);
      const storePage = adapter
        ? await _listPersonalFileConversationItems(
            new Map([[runtimeSlug, adapter]]),
            authority.userId,
            pageQuery.data.limit,
            sessionMessageReader,
          )
        : { items: [], hasMore: false };
      const historyPage = sessionMessageReader
        ? await sessionMessageReader.listConversationHistoryPage(authority, {
            limit: pageQuery.data.limit,
            cursor: pageQuery.data.cursor,
            signal: c.req.raw.signal,
            agentSlug: slug,
          })
        : { items: [], hasMore: false };
      conversationOps.add(1, {
        operation: 'history_list',
        source: 'orchestration',
        outcome: historyPage.items.length > 0 ? 'available' : 'empty',
      });
      const byId = new Map(
        [...storePage.items, ...historyPage.items].map((conversation) => [
          conversation.id,
          conversation,
        ]),
      );
      const mayRename = mayReachRenameRoute(c);
      const items = [...byId.values()]
        .sort(compareConversationRecency)
        .slice(0, pageQuery.data.limit)
        .map((item) => ({
          ...item,
          canRename:
            mayRename &&
            (item.source === 'store' ||
              sessionMessageReader?.canUserRenameConversation?.(
                item.id,
                authority,
                isNarrowedDeviceRequest(c.req.raw),
              ) === true),
        }));
      return c.json({
        success: true,
        data: {
          items,
          hasMore:
            historyPage.hasMore ||
            storePage.hasMore ||
            byId.size > items.length,
          ...(runtimeOnly && historyPage.nextCursor
            ? { nextCursor: historyPage.nextCursor }
            : {}),
        },
      });
    } catch (error: unknown) {
      return conversationRouteFailure(
        c,
        logger,
        'Failed to load conversations',
        error,
      );
    }
  });

  /**
   * v2 (E-29): who may change a stored conversation (rename it, retitle it,
   * delete it). Its owner, or the operator, who passes every check. An agent
   * acts only on conversations its session's owner owns, even for the
   * operator: it never answers for another principal. A conversation of
   * anyone else's reads as absent. A conversation with no stored record
   * (an unstarted fork) is left to the route's own authority checks, except
   * for an agent, which acts only on a stored conversation its owner owns.
   * An id with no principal kind is the host account name an older
   * composition passes for its single owner (`getUserId`), so it is the
   * operator too.
   */
  const mayChangeStoredConversation = (
    request: Request,
    stored: { userId: string } | null | undefined,
    userId: string,
  ): boolean => {
    const agent = isPrincipalScopedAgentRequest(request);
    if (!stored) return !agent && !isRemoteStationPrincipal(userId);
    return mayUseStoredConversation(stored.userId, userId, agent);
  };

  /** A chat that lives outside the file store and that this caller may read. */
  const readableWithoutRecord = async (
    conversationId: string,
    authority: SessionReadAuthority,
  ): Promise<boolean> =>
    Boolean(
      sessionMessageReader?.readForkConversation?.(conversationId, authority) ??
        (await sessionMessageReader?.readSessionConversation(
          conversationId,
          authority,
        )),
    );

  // Update conversation (e.g., title)
  app.patch(
    '/:slug/conversations/:conversationId',
    validate(conversationUpdateSchema),
    async (c) => {
      try {
        conversationOps.add(1, {
          operation: 'update',
          agent: param(c, 'slug'),
        });
        const slug = param(c, 'slug');
        const conversationId = param(c, 'conversationId');
        const authority = authorityFor(c.req.raw);

        // File-memory conversations have no tenant binding. In hosted mode a
        // PATCH must not probe the adapter (or lazily create one) to discover
        // whether an unbound transcript exists.
        if (isHostedSessionReadAuthority(authority)) {
          return c.json(
            { success: false, error: 'Conversation not found' },
            404,
          );
        }
        // An engine's chat: Station keeps the person's name beside the
        // automatic title. Decided before the Agent's file store, which a chat
        // outlives and does not hold.
        const runtime = await sessionMessageReader?.readSessionConversation(
          conversationId,
          authority,
        );
        if (runtime) {
          const { title } = getBody(c) as { title?: string };
          if (title === undefined)
            return c.json({ success: false, error: ONLY_THE_NAME }, 409);
          const requested = requestedConversationName(title);
          if ('error' in requested)
            return c.json({ success: false, error: requested.error }, 400);
          const renamed = sessionMessageReader?.renameConversation?.(
            runtime.id,
            requested.name,
            authority,
            isNarrowedDeviceRequest(c.req.raw),
          );
          if (!renamed)
            return c.json(
              { success: false, error: "This chat can't be renamed here." },
              403,
            );
          return c.json({
            success: true,
            data: {
              ...runtime,
              title: renamed.title,
              ...(requested.name ? { titleSource: 'user' as const } : {}),
            },
          });
        }
        const adapter = getAdapter(runtimeAgentKey(slug));

        if (!adapter) {
          return c.json({ success: false, error: 'Agent not found' }, 404);
        }

        // Renaming changes a stored record: one the store doesn't hold is as
        // absent as a hidden one, for everybody.
        const stored = await adapter.getConversation(conversationId);
        if (
          !stored ||
          !mayChangeStoredConversation(c.req.raw, stored, authority.userId)
        )
          return c.json(
            { success: false, error: 'Conversation not found' },
            404,
          );
        const { title } = getBody(c) as { title?: string };
        if (title === undefined)
          return c.json({ success: false, error: ONLY_THE_NAME }, 409);
        // From the record as it is by then: a turn may just have ended in it.
        const updated = await adapter.updateConversation(
          conversationId,
          (current) => renamedByPerson(title, current),
        );
        if (title.trim())
          sessionMessageReader?.nameUnstartedFork?.(
            conversationId,
            title.trim(),
            authority,
          );

        return c.json({ success: true, data: updated });
      } catch (error: unknown) {
        return conversationRouteFailure(
          c,
          logger,
          'Failed to update conversation',
          error,
        );
      }
    },
  );

  app.post(
    '/:slug/conversations/:conversationId/regenerate-title',
    validate(regenerateTitleSchema),
    async (c) => {
      const slug = param(c, 'slug');
      const conversationId = param(c, 'conversationId');
      try {
        const authority = authorityFor(c.req.raw);
        if (isHostedSessionReadAuthority(authority)) {
          chatTitleRegenerated.add(1, { outcome: 'not_found' });
          return c.json(
            { success: false, error: 'Conversation not found' },
            404,
          );
        }
        const adapter = getAdapter(runtimeAgentKey(slug));
        const conversation = await adapter?.getConversation(conversationId);
        if (
          !adapter ||
          !conversation ||
          !mayChangeStoredConversation(
            c.req.raw,
            conversation,
            authority.userId,
          )
        ) {
          chatTitleRegenerated.add(1, { outcome: 'not_found' });
          return c.json(
            { success: false, error: 'Conversation not found' },
            404,
          );
        }
        const titleSource =
          conversation.metadata &&
          typeof conversation.metadata === 'object' &&
          !Array.isArray(conversation.metadata)
            ? (conversation.metadata as { titleSource?: unknown }).titleSource
            : undefined;
        if (titleSource === 'user' && !getBody(c).replaceManualTitle) {
          chatTitleRegenerated.add(1, { outcome: 'confirmation_required' });
          return c.json(
            {
              success: false,
              error: 'Confirmation required to replace a manual title',
            },
            409,
          );
        }
        if (!runtimeContext) throw new Error('Title generation unavailable');
        // Model-bound: the title prompt quotes every user message, so the
        // failed-turn marker (a UI record) is excluded, not just scrubbed.
        const messages = excludeChatErrorMarkers(
          latestMessageVersions(
            await adapter.getMessages(getUserId(), conversationId),
          ),
        );
        const textFor = (role: string) =>
          messages
            .filter((message) => message.role === role)
            .map((message) =>
              typeof message.content === 'string'
                ? message.content
                : Array.isArray(message.parts)
                  ? message.parts
                      .map((part: { text?: unknown }) =>
                        typeof part.text === 'string' ? part.text : '',
                      )
                      .join('\n')
                  : '',
            )
            .filter(Boolean)
            .join('\n\n');
        const firstUserText = textFor('user');
        const assistantText = textFor('assistant');
        if (!firstUserText && !assistantText) {
          // A real conversation with no usable text has nothing to title.
          // Sending empty strings to the model either mints a generic title
          // from nothing or fails opaquely — both dishonest (archive#2569
          // review finding).
          chatTitleRegenerated.add(1, { outcome: 'empty' });
          return c.json(
            { success: false, error: 'Conversation has no content to title' },
            409,
          );
        }
        const title = await generateConversationTitle({
          ctx: runtimeContext,
          firstUserText,
          assistantText,
        });
        if (!title) throw new Error('Title generation failed');
        // Re-read before writing: a manual rename can land while the model
        // is generating, and an unconditional write here would overwrite the
        // newer human title AND falsify its provenance to 'generated'. The
        // first-turn generator re-reads for exactly this reason; a
        // regeneration is not exempt (archive#2569 review finding — the
        // CAS-less read-modify-write class).
        const current = await adapter.getConversation(conversationId);
        const snapshotTitle =
          typeof conversation.title === 'string' ? conversation.title : null;
        const snapshotTitleSource = titleSource;
        const currentTitle =
          typeof current?.title === 'string' ? current.title : null;
        const currentTitleSource =
          current?.metadata &&
          typeof current.metadata === 'object' &&
          !Array.isArray(current.metadata)
            ? (current.metadata as { titleSource?: unknown }).titleSource
            : undefined;
        if (
          current &&
          (currentTitle !== snapshotTitle ||
            (currentTitleSource === 'user' && snapshotTitleSource !== 'user'))
        ) {
          chatTitleRegenerated.add(1, { outcome: 'stale' });
          return c.json(
            {
              success: false,
              error: 'Conversation title changed while regenerating',
            },
            409,
          );
        }
        const metadata =
          current?.metadata &&
          typeof current.metadata === 'object' &&
          !Array.isArray(current.metadata)
            ? current.metadata
            : {};
        const updated = await adapter.updateConversation(conversationId, {
          title,
          metadata: { ...metadata, titleSource: 'generated' },
        });
        chatTitleRegenerated.add(1, { outcome: 'success' });
        return c.json({ success: true, data: updated });
      } catch (error) {
        chatTitleRegenerated.add(1, { outcome: 'error' });
        return conversationRouteFailure(
          c,
          logger,
          'Failed to regenerate conversation title',
          error,
        );
      }
    },
  );

  /** Station notes it, and tries again by itself while the index is in use. */
  const forgetWords = async (conversationId: string) => {
    try {
      await forgetInKnowledge?.([conversationId]);
    } catch (error) {
      logger.warn('Deleted words are still in the Knowledge index', { error });
    }
  };

  // Delete conversation
  const deleteConversation = async (c: Context, ownerOnly: boolean) => {
    const ownedNotFound = () =>
      c.json(
        {
          success: false,
          error: 'Conversation not found',
          code: 'owned_conversation_not_found',
        },
        404,
      );
    const incompleteRetirement = () =>
      c.json(
        {
          success: false,
          error:
            'The fork was retired, but its saved conversation cleanup did not finish.',
          code: 'owned_conversation_deletion_incomplete',
        },
        409,
      );
    let forkRetired = false;
    let anythingGone = ownerOnly;
    try {
      if (ownerOnly && !mayUseOwnedConversationRoute?.(c))
        return ownedNotFound();
      conversationOps.add(1, { operation: 'delete', agent: param(c, 'slug') });
      const slug = param(c, 'slug');
      const conversationId = param(c, 'conversationId');
      const authority = authorityFor(c.req.raw);

      // See the PATCH counterpart above. A delete is especially important to
      // fence before the adapter because the file store is process-global in a
      // hosted deployment.
      if (isHostedSessionReadAuthority(authority)) {
        if (ownerOnly) return ownedNotFound();
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      }
      const agentKey = runtimeAgentKey(slug);
      const adapter = getAdapter(agentKey);

      if (!adapter) {
        if (ownerOnly) return ownedNotFound();
        return c.json({ success: false, error: 'Agent not found' }, 404);
      }
      // #2377 slice B: a station-control agent deletes only a conversation
      // its session's owner owns (a bound operator caller is not scoped).
      // The file store deletes by id alone, so the owner is compared here,
      // before it, and a conversation of anyone else's reads as absent.
      // v2 (E-29): anyone else deletes only their own, and the operator any.
      const storedNow = await adapter.getConversation(conversationId);
      if (
        !mayChangeStoredConversation(c.req.raw, storedNow, authority.userId) ||
        // What follows also clears everybody's inbox marks of this id, so an
        // id of somebody else's chat must not pass for an unstarted one.
        (!storedNow &&
          !mayUseStoredConversation(undefined, authority.userId, false) &&
          !(await readableWithoutRecord(conversationId, authority)))
      ) {
        if (ownerOnly) return ownedNotFound();
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      }
      // #5869: a held chat's Agent deletes no conversation outside its own
      // and its delegates; decided once the conversation was found.
      if (
        automationChatSendsOutside(
          automationChatHold,
          c.req.raw,
          conversationId,
        )
      )
        return automationChatHeldChangeRefusal(c);
      const current = () =>
        mayUseOwnedConversationRoute?.(c, authority.userId) === true;
      const ownsStoredConversation = (
        stored: { userId: string; resourceId: string } | null,
      ) =>
        !!stored &&
        sameOwner(stored.userId, authority.userId) &&
        (stored.resourceId === agentKey || stored.resourceId === slug);
      if (
        ownerOnly &&
        (!ownsStoredConversation(
          await adapter.getConversation(conversationId),
        ) ||
          !current())
      )
        return ownedNotFound();
      const runtimeConversation =
        await sessionMessageReader?.readSessionConversation(
          conversationId,
          authority,
        );
      if (ownerOnly && !current()) return ownedNotFound();
      if (runtimeConversation) {
        return c.json(
          {
            success: false,
            error: 'Delete this chat in the Station app.',
            code: 'delete_in_app',
          },
          409,
        );
      }

      const deleted = await reserveFork(conversationId, async () => {
        if (
          ownerOnly &&
          (!ownsStoredConversation(
            await adapter.getConversation(conversationId),
          ) ||
            !current())
        )
          return false;
        const fork = sessionMessageReader?.readForkConversation?.(
          conversationId,
          authority,
        );
        if (
          fork === null ||
          (fork && runtimeAgentKey(fork.resourceId) !== runtimeAgentKey(slug))
        )
          throw new ConversationForkContextError(
            'The requested fork was not found.',
          );
        if (fork) {
          if (!sessionMessageReader?.deleteUnstartedConversationForkContext)
            throw new ConversationForkContextError(
              'The fork lifecycle owner is unavailable.',
            );
          // Tombstone before file cleanup: a failed file deletion must never
          // leave the retained seed eligible for a provider start.
          const retired =
            await sessionMessageReader.deleteUnstartedConversationForkContext(
              conversationId,
              authority,
              ...(ownerOnly ? [current] : []),
            );
          if (ownerOnly && !retired) return false;
          forkRetired = ownerOnly && retired;
        }
        if (ownerOnly) {
          return adapter.deleteOwnedConversation(
            conversationId,
            (stored) => ownsStoredConversation(stored) && current(),
          );
        }
        const stored = await adapter.getConversation(conversationId);
        await adapter.deleteConversation(conversationId);
        // One that stays keeps its words in the index too.
        anythingGone =
          !!stored && !(await adapter.getConversation(conversationId));
        return true;
      });
      if (!deleted)
        return forkRetired ? incompleteRetirement() : ownedNotFound();
      // Right after the chat, before anything that can fail.
      if (anythingGone) await forgetWords(conversationId);
      // Derived summaries do not outlive their source conversation. Their
      // owner-scoped coordinate prevents an ID reused later from inheriting
      // this conversation's derived text.
      const summaryCoordinate = summaryCoordinateFor(
        authority,
        slug,
        conversationId,
      );
      summaryCoordinator.invalidate(summaryCoordinate);
      if (sessionSummaries.delete)
        await sessionSummaries.delete(summaryCoordinate);
      else await sessionSummaries.dismiss(summaryCoordinate);
      // Nobody's settled or hidden record outlives the conversation, so the
      // per-person inbox maps stay bounded by what still exists. The delete
      // has happened; a failed prune is logged, not reported as a failure.
      try {
        conversationWorkState?.forget([conversationId]);
      } catch (error) {
        logger.warn('Could not prune inbox records of a deleted conversation', {
          error,
        });
      }

      return c.json({ success: true });
    } catch (error: unknown) {
      if (forkRetired) {
        logger.warn(
          'Could not finish owned conversation cleanup after fork retirement',
          { error },
        );
        return incompleteRetirement();
      }
      return conversationRouteFailure(
        c,
        logger,
        'Failed to delete conversation',
        error,
      );
    }
  };
  app.delete('/:slug/conversations/:conversationId', (c) =>
    deleteConversation(c, false),
  );
  app.delete('/:slug/conversations/:conversationId/owned', (c) =>
    deleteConversation(c, true),
  );

  // Get messages for a conversation
  // The one unified read seam (`conversation-message-reader.ts`): every
  // Session in the conversation's lineage, memory store then the runtime-
  // event projection per Session, served sanitized.
  const { readConversationMessages, readAddressedConversationMessages } =
    createConversationMessageReader({
      getAdapter,
      authorityFor,
      sessionMessageReader,
      logger,
    });

  const summaryCoordinateFor = (
    authority: SessionReadAuthority,
    slug: string,
    conversationId: string,
  ): SessionSummaryCoordinate => ({
    // Hosted session identity is tenant-owned; personal identity remains tied
    // to the authenticated user rather than a process-global file path.
    ownerScope: isHostedSessionReadAuthority(authority)
      ? `tenant:${authority.tenantExecutionContext?.tenantId ?? 'unbound'}`
      : `user:${authority.userId}`,
    agentSlug: runtimeAgentKey(slug),
    conversationId,
  });

  /**
   * The sole authority seam for every summary verb. It proves the conversation
   * exists under the request authority before the derived-data store can be
   * read or mutated, and returns the owner-scoped durable coordinate.
   */
  const authorizeSessionSummaryConversation = async (
    request: Request,
    slug: string,
    conversationId: string,
  ): Promise<
    | {
        coordinate: SessionSummaryCoordinate;
        messages: ConversationMessage[];
        authority: SessionReadAuthority;
      }
    | undefined
  > => {
    const authority = authorityFor(request);
    if (
      isHostedSessionReadAuthority(authority) &&
      !authority.tenantExecutionContext
    ) {
      return undefined;
    }
    const adapter = isHostedSessionReadAuthority(authority)
      ? null
      : getAdapter(runtimeAgentKey(slug));
    const storedConversation = adapter
      ? await adapter.getConversation(conversationId)
      : null;
    // v2 (E-29): a summary reads the transcript, so a stored conversation
    // needs its owner, or the operator.
    if (
      storedConversation &&
      !mayUseStoredConversation(
        storedConversation.userId,
        authority.userId,
        isPrincipalScopedAgentRequest(request),
      )
    )
      return undefined;
    const sessionConversation = storedConversation
      ? null
      : await sessionMessageReader?.readSessionConversation(
          conversationId,
          authority,
        );
    if (!storedConversation && !sessionConversation) return undefined;

    const { messages } = await readConversationMessages(
      request,
      slug,
      conversationId,
    );
    return {
      coordinate: summaryCoordinateFor(authority, slug, conversationId),
      messages,
      authority,
    };
  };

  /**
   * A summary is fresh only when its captured contiguous complete-message
   * extent still joins the current transcript and still reaches its end.
   * Partial tail input is deliberately not counted as a complete extent.
   */
  const summaryIsStale = (
    summary: StoredSessionSummary | StoredSessionSummaryV1,
    messages: ConversationMessage[],
    sourceRevision?: string,
  ): boolean => {
    if ('version' in summary)
      return (
        summary.sourceRevision !==
        (sourceRevision ?? conversationIntentRevision(messages))
      );
    const from = messages.findIndex(
      (message) => message.id === summary.summarizedFromMessageId,
    );
    const through = messages.findIndex(
      (message) => message.id === summary.summarizedThroughMessageId,
    );
    if (from < 0 || through < from || through !== messages.length - 1)
      return true;
    if (summary.partialMessageIncluded) {
      return (
        summary.summarizedMessageCount !== 0 ||
        summary.summarizedFromMessageId !== summary.summarizedThroughMessageId
      );
    }
    return through - from + 1 !== summary.summarizedMessageCount;
  };

  const projectSummary = (
    summary: StoredSessionSummary | StoredSessionSummaryV1,
    messages: ConversationMessage[],
    sourceRevision?: string,
  ) => {
    if ('version' in summary)
      return {
        ...summary,
        verificationRefs: summary.verificationRefs ?? [],
        stale: summaryIsStale(summary, messages, sourceRevision),
      };
    // v1 is readable but never gains new authority. Regeneration writes v2.
    return {
      version: 1 as const,
      ...summary,
      overview: summary.text,
      goals: [],
      constraints: [],
      progress: [],
      nextSteps: [],
      reportedCompletion: [],
      verificationRefs: [],
      contextBoundaryCount: 0,
      sourceRange: {
        fromMessageId: summary.summarizedFromMessageId,
        throughMessageId: summary.summarizedThroughMessageId,
        messageCount: summary.summarizedMessageCount,
      },
      sourceRevision: undefined,
      stale: summaryIsStale(summary, messages, sourceRevision),
    };
  };

  app.get('/:slug/conversations/:conversationId/messages', async (c) => {
    try {
      conversationOps.add(1, {
        operation: 'messages',
        agent: param(c, 'slug'),
      });
      const slug = param(c, 'slug');
      const conversationId = param(c, 'conversationId');
      const read = await readAddressedConversationMessages(
        c.req.raw,
        slug,
        conversationId,
        mayAnswerServerLogRequest(
          c.req.raw,
          isRequestPrincipalCurrent,
          grantedPairingScope(c),
        ),
      );
      if (!read)
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      // #5869: decided once the caller has read it, as for a fork.
      if (
        automationChatHeldFromRequest(
          automationChatHold,
          c.req.raw,
          conversationId,
        )
      )
        return automationChatHeldReadRefusal(c);
      const { messages, source } = read;
      if (source !== 'store') {
        conversationOps.add(1, {
          operation: 'history_restore',
          source: 'orchestration',
          outcome: source === 'orchestration' ? 'restored' : 'empty',
        });
      }
      return c.json({ success: true, data: messages });
    } catch (error: unknown) {
      return conversationRouteFailure(
        c,
        logger,
        'Failed to load messages',
        error,
      );
    }
  });

  /**
   * Summary is a separately persisted, user-requested derived view. It is
   * intentionally not a context-management operation and never writes a
   * message: treating model output about a transcript as a transcript turn
   * would contaminate the thing it describes.
   */
  app.get('/:slug/conversations/:conversationId/summary', async (c) => {
    try {
      const slug = param(c, 'slug');
      const conversationId = param(c, 'conversationId');
      const authorized = await authorizeSessionSummaryConversation(
        c.req.raw,
        slug,
        conversationId,
      );
      if (!authorized)
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      const summary = await sessionSummaries.read(authorized.coordinate);
      if (!summary || ('dismissedAt' in summary && summary.dismissedAt))
        return c.json({ success: true, data: null });
      // Preserve v1 reads without forcing their legacy payload through the v2
      // authoritative source extractor. Regeneration is the migration seam.
      if (!('version' in summary))
        return c.json({
          success: true,
          data: projectSummary(summary, authorized.messages),
        });
      const source = await readSummarySource(
        conversationId,
        authorized.messages,
        authorized.authority,
      );
      return c.json({
        success: true,
        data: projectSummary(
          summary,
          authorized.messages,
          source.source.revision,
        ),
      });
    } catch (error) {
      return conversationRouteFailure(
        c,
        logger,
        'Failed to load session summary',
        error,
      );
    }
  });

  app.post('/:slug/conversations/:conversationId/summary', async (c) => {
    let generationToken: { key: string; epoch: number } | null = null;
    try {
      const slug = param(c, 'slug');
      const conversationId = param(c, 'conversationId');
      if (!runtimeContext)
        throw new Error('Session summary generation unavailable');
      const authorized = await authorizeSessionSummaryConversation(
        c.req.raw,
        slug,
        conversationId,
      );
      if (!authorized)
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      const { messages } = authorized;
      const sourceRead = await readSummarySource(
        conversationId,
        messages,
        authorized.authority,
      );
      const turnState = sessionMessageReader as
        | { hasActiveTurn?(conversationId: string): boolean }
        | undefined;
      // `conversationId` is a stable aggregate, not a runtime Session. A
      // successor can be running while its predecessor is idle, so quiescence
      // must ask the event window's current lineage member.
      if (
        sourceRead.currentSessionId &&
        turnState?.hasActiveTurn?.(sourceRead.currentSessionId)
      )
        return c.json(
          {
            success: false,
            code: 'summary_conversation_not_quiescent',
            error:
              'Wait for the current turn to settle before generating a summary.',
          },
          409,
        );
      const source = sourceRead.source;
      if (source.messages.length === 0) {
        return c.json(
          { success: false, error: 'Conversation has no content to summarize' },
          409,
        );
      }
      generationToken = summaryCoordinator.begin(authorized.coordinate);
      if (!generationToken)
        return c.json(
          {
            success: false,
            code: 'summary_generation_in_flight',
            error:
              'Summary generation is already in progress for this conversation.',
          },
          409,
        );
      const generated = await generateSessionSummary({
        ctx: runtimeContext,
        messages: source.messages,
        transcriptOverride: source.transcript,
      });
      if (isSessionSummaryFailure(generated)) {
        if (
          generated.kind === 'timeout' &&
          generated.settles &&
          generationToken
        ) {
          summaryCoordinator.finishWhenSettled(
            generationToken,
            generated.settles,
          );
          generationToken = null;
        }
        // archive#3026 named the reason; archive#3148 made the generator COMPUTE it. It
        // used to return a bare null from four distinct situations, and this
        // rendered all four as "no structure model is configured or the
        // transcript was empty" — two causes, neither computed, one of them
        // unreachable because the empty-conversation case already returned a
        // 409 twenty lines above. The generator now says which.
        throw new Error(
          `Session summary generation failed: ${generated.message}`,
        );
      }
      const afterGeneration = await authorizeSessionSummaryConversation(
        c.req.raw,
        slug,
        conversationId,
      );
      const generationRevision = source.revision;
      // A token, the conversation authority, and the canonical revision must
      // all still agree immediately before the atomic sidecar write.
      if (
        !afterGeneration ||
        !summaryCoordinator.current(generationToken) ||
        (
          await readSummarySource(
            conversationId,
            afterGeneration.messages,
            afterGeneration.authority,
          )
        ).source.revision !== generationRevision
      )
        return c.json(
          {
            success: false,
            code: 'summary_source_changed',
            error:
              'Conversation changed while generating; regenerate from the current transcript.',
          },
          409,
        );
      const summary = redactIntentSummaryValue({
        ...generated,
        sourceRevision: generationRevision,
        // Source selection owns every range. Model output is never allowed to
        // widen, join across, or substitute its provenance extent.
        sourceRanges: source.ranges,
        sourceRange: source.ranges.at(-1)!,
        summarizedFromMessageId: source.messages[0]!.id,
        summarizedThroughMessageId: source.messages.at(-1)!.id,
        summarizedMessageCount: source.messages.length,
        partialMessageIncluded: source.partialMessageIncluded,
        generationUsage: generated.generationUsage ?? { state: 'unknown' },
        contextBoundaryCount: source.contextBoundaryCount,
        contextBoundaries: source.contextBoundaries,
        relatedEvidenceRefs: source.relatedEvidenceRefs,
        // Task links are related investigation evidence, not verification.
        verificationRefs: source.verificationRefs,
        generatedAt: new Date().toISOString(),
      });
      await sessionSummaries.write(authorized.coordinate, summary);
      conversationOps.add(1, {
        operation: 'summary_generate',
        outcome: 'success',
      });
      return c.json({
        success: true,
        data: {
          ...summary,
          stale: summaryIsStale(
            summary,
            afterGeneration.messages,
            generationRevision,
          ),
        },
      });
    } catch (error) {
      conversationOps.add(1, {
        operation: 'summary_generate',
        outcome: 'error',
      });
      return conversationRouteFailure(
        c,
        logger,
        'Failed to generate session summary',
        error,
      );
    } finally {
      if (generationToken) summaryCoordinator.finish(generationToken);
    }
  });

  app.delete('/:slug/conversations/:conversationId/summary', async (c) => {
    try {
      const authorized = await authorizeSessionSummaryConversation(
        c.req.raw,
        param(c, 'slug'),
        param(c, 'conversationId'),
      );
      if (!authorized)
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      summaryCoordinator.invalidate(authorized.coordinate);
      if (sessionSummaries.delete)
        await sessionSummaries.delete(authorized.coordinate);
      else await sessionSummaries.dismiss(authorized.coordinate);
      conversationOps.add(1, {
        operation: 'summary_dismiss',
        outcome: 'success',
      });
      return c.json({ success: true });
    } catch (error) {
      conversationOps.add(1, {
        operation: 'summary_dismiss',
        outcome: 'error',
      });
      return conversationRouteFailure(
        c,
        logger,
        'Failed to dismiss session summary',
        error,
      );
    }
  });

  app.post(
    '/:slug/conversations/:conversationId/summary/dismiss',
    async (c) => {
      const authorized = await authorizeSessionSummaryConversation(
        c.req.raw,
        param(c, 'slug'),
        param(c, 'conversationId'),
      );
      if (!authorized)
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      summaryCoordinator.invalidate(authorized.coordinate);
      await sessionSummaries.dismiss(authorized.coordinate);
      return c.json({ success: true });
    },
  );

  app.post('/:slug/conversations/:conversationId/summary/show', async (c) => {
    const authorized = await authorizeSessionSummaryConversation(
      c.req.raw,
      param(c, 'slug'),
      param(c, 'conversationId'),
    );
    if (!authorized)
      return c.json({ success: false, error: 'Conversation not found' }, 404);
    if (sessionSummaries.show)
      await sessionSummaries.show(authorized.coordinate);
    return c.json({ success: true });
  });

  /**
   * archive#1999 S2: export a conversation as a portable @kontourai/thread
   * (or any ferry output format). Reads through the SAME unified path as
   * /messages, so every engine family — Station engine (VoltAgent/Strands),
   * Claude Code, Codex, ACP-connected apps — exports identically.
   */
  app.get('/:slug/conversations/:conversationId/export', async (c) => {
    try {
      const slug = param(c, 'slug');
      const conversationId = param(c, 'conversationId');
      const format = c.req.query('format') ?? 'thread';
      if (!(OUTPUT_FORMATS as readonly string[]).includes(format)) {
        return c.json(
          {
            success: false,
            error: `Unknown export format "${format}" (expected: ${OUTPUT_FORMATS.join(', ')})`,
          },
          400,
        );
      }
      conversationOps.add(1, {
        operation: 'export',
        agent: slug,
        format,
      });
      const read = await readAddressedConversationMessages(
        c.req.raw,
        slug,
        conversationId,
      );
      if (!read)
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      const { messages, source, absence } = read;
      if (messages.length === 0) {
        // Three different answers, and the read already knows which one it
        // is. The undetermined case keeps the either/or wording on purpose:
        // a hosted read deliberately never looks the conversation up, so
        // naming either cause there would be a claim nothing computed.
        return c.json(
          {
            success: false,
            error:
              absence === 'not-found'
                ? 'Conversation not found'
                : absence === 'no-messages'
                  ? 'Conversation has no messages to export'
                  : 'Conversation not found or empty',
          },
          404,
        );
      }
      const runtimeSlug = runtimeAgentKey(slug);
      const adapter = getAdapter(runtimeSlug);
      const conversation =
        source === 'store' && adapter
          ? await adapter.getConversation(conversationId)
          : null;
      const title =
        typeof (conversation as { title?: unknown } | null)?.title === 'string'
          ? (conversation as { title: string }).title
          : undefined;
      const thread = conversationToThread(messages, {
        threadId: conversationId,
        title,
      });
      if (thread.messages.length === 0) {
        // Not the same failure as above: the conversation was found and it
        // had messages — none of them survived projection into a thread
        // (e.g. every part was empty). Saying "not found" here sends the
        // user to look for a conversation that is sitting right there.
        return c.json(
          {
            success: false,
            error: 'Conversation has no exportable messages',
          },
          404,
        );
      }
      const body = exportThread(thread, format as OutputFormat);
      return c.body(body, 200, {
        'Content-Type':
          format === 'markdown'
            ? 'text/markdown; charset=utf-8'
            : 'application/json; charset=utf-8',
      });
    } catch (error: unknown) {
      return conversationRouteFailure(
        c,
        logger,
        'Failed to export conversation',
        error,
      );
    }
  });

  // Manage conversation context (summarize, trim, etc.)
  app.post(
    '/:slug/conversations/:conversationId/context',
    validate(contextActionSchema),
    async (c) => {
      try {
        const slug = param(c, 'slug');
        const conversationId = param(c, 'conversationId');
        const authority = authorityFor(c.req.raw);
        // Context management mutates file-backed transcript state. It has no
        // session projection equivalent, so it is unavailable rather than
        // tenant-blind in hosted mode.
        if (isHostedSessionReadAuthority(authority)) {
          return c.json(
            { success: false, error: 'Conversation not found' },
            404,
          );
        }
        // v2 (E-29): adding context or clearing history changes the
        // conversation, so it needs its owner, or the operator outside an
        // agent; a remote Station never may. A conversation that is not
        // stored yet is the operator's to start.
        const storedConversation =
          (await getAdapter(runtimeAgentKey(slug))?.getConversation(
            conversationId,
          )) ?? null;
        const agent = isPrincipalScopedAgentRequest(c.req.raw);
        if (
          !(storedConversation
            ? mayUseStoredConversation(
                storedConversation.userId,
                authority.userId,
                agent,
              )
            : !agent &&
              mayUseStoredConversation(undefined, authority.userId, false))
        )
          return c.json(
            { success: false, error: 'Conversation not found' },
            404,
          );
        const { action, content } = getBody(c);
        const result = await ConversationManager.manageConversationContext(
          runtimeAgentKey(slug),
          conversationId,
          action,
          content,
          memoryAdapters,
        );
        if (action === 'clear-history' && storedConversation)
          await forgetWords(conversationId);
        return c.json(result);
      } catch (error: unknown) {
        return conversationRouteFailure(
          c,
          logger,
          'Failed to manage conversation context',
          error,
        );
      }
    },
  );

  // Get conversation token/stats
  app.get('/:slug/conversations/:conversationId/stats', async (c) => {
    try {
      const slug = param(c, 'slug');
      const conversationId = param(c, 'conversationId');
      const authority = authorityFor(c.req.raw);
      // v2 (E-29): a stored conversation's stats describe its transcript, so
      // they need its owner, or the operator; anyone else's reads as absent.
      const storedConversation = isHostedSessionReadAuthority(authority)
        ? null
        : await getAdapter(runtimeAgentKey(slug))?.getConversation(
            conversationId,
          );
      const mayUse = mayUseStoredConversation(
        storedConversation?.userId,
        authority.userId,
        isPrincipalScopedAgentRequest(c.req.raw),
      );
      // Without a stored record, a chat the caller can read is the only other
      // reason to answer: an invented id would tell an Agent's model and size.
      if (
        !isHostedSessionReadAuthority(authority) &&
        !mayUse &&
        (storedConversation ||
          !(await readableWithoutRecord(conversationId, authority)))
      )
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      const data = await ConversationManager.getConversationStats(
        runtimeAgentKey(slug),
        conversationId,
        isHostedSessionReadAuthority(authority) ? new Map() : memoryAdapters,
        agentFixedTokens!,
        agentTools as any,
        configLoader as any,
        appConfig as any,
        modelCatalog,
        logger,
        sessionMessageReader
          ? (threadId: string) =>
              sessionMessageReader.readConversationUsage?.(
                threadId,
                authority,
              ) ?? sessionMessageReader.readSessionUsage?.(threadId, authority)
          : undefined,
        resolveContextWindowTokens,
        // #3112: the conversation's stats are its whole lineage's, as its
        // message read is.
        boundedConversationSessionIds(sessionMessageReader, conversationId),
      );
      const response = parseConversationStatsResponse(data);
      if (!response) throw new Error('Conversation stats response was invalid');
      return c.json({ success: true, data: response });
    } catch (error: unknown) {
      return conversationRouteFailure(
        c,
        logger,
        'Failed to get conversation stats',
        error,
      );
    }
  });

  return app;
}

interface ConversationForkProvenanceReader {
  readConversationForkProvenance(
    conversationId: string,
    options?: { includeSideChats?: boolean },
  ): {
    forkedFrom?: ConversationForkProvenance;
    forkedTo: ConversationForkProvenance[];
  };
  readConversationForkProvenanceBatch?(
    conversationIds: readonly string[],
    options?: { includeSideChats?: boolean },
  ): Map<
    string,
    {
      forkedFrom?: ConversationForkProvenance;
      forkedTo: ConversationForkProvenance[];
    }
  >;
}

interface ConversationInventoryDeps {
  memoryAdapters: Map<string, FileMemoryAdapter>;
  sessionConversationReader: Pick<
    SessionMessageReader,
    'successorConversationId'
  > & {
    listConversationHistoryPage(
      authority: SessionReadAuthority,
      options: {
        limit: number;
        cursor?: string;
        signal?: AbortSignal;
        includeExecutionFlags?: boolean;
      },
    ): Promise<{
      items: ConversationListItem[];
      hasMore: boolean;
      nextCursor?: string;
    }>;
  };
  eventStore?: ConversationForkProvenanceReader;
}

/**
 * One page of the caller's conversation inventory, without read state. The
 * inventory route and the read-marker version source (#3075) both read
 * through here, so "the version the inbox shows" has exactly one derivation.
 * Hosted requests read only the cursor-paged, authority-scoped runtime index;
 * personal requests also fold in one bounded page of local file records.
 */
async function readConversationInventoryPage(
  {
    memoryAdapters,
    sessionConversationReader,
    eventStore,
  }: ConversationInventoryDeps,
  authority: SessionReadAuthority,
  query: { limit: number; cursor?: string; signal?: AbortSignal },
  /**
   * Whether the page's fork facts include side chats. Absent: the store's own
   * answer (the gated store applies the preview). The read-marker versions pass
   * `false`: they use no fork fact, so they never look at side chats.
   */
  forkFacts?: { includeSideChats?: boolean },
  runtimeOnly = false,
): Promise<{
  items: ConversationListItem[];
  hasMore: boolean;
  nextCursor?: string;
  historyItemCount: number;
}> {
  const hosted = isHostedSessionReadAuthority(authority);
  const historyPage =
    await sessionConversationReader.listConversationHistoryPage(
      authority,
      runtimeOnly ? { ...query, includeExecutionFlags: true } : query,
    );
  const sessionItems = historyPage.items.map((item) => ({
    ...item,
    agentSlug: publicAgentIdFromRuntimeKey(item.agentSlug),
  }));
  const storePage =
    hosted || runtimeOnly
      ? { items: [], hasMore: false }
      : await _listPersonalFileConversationItems(
          memoryAdapters,
          authority.userId,
          query.limit,
          sessionConversationReader,
        );
  const byId = new Map(
    [...storePage.items, ...sessionItems].map((item) => [item.id, item]),
  );
  const combined = [...byId.values()]
    .sort(compareConversationRecency)
    .slice(0, query.limit);
  const provenanceById = eventStore?.readConversationForkProvenanceBatch?.(
    combined.map((item) => item.id),
    forkFacts,
  );
  const items = combined.map((item): ConversationListItem => {
    const forkProvenance =
      provenanceById?.get(item.id) ??
      eventStore?.readConversationForkProvenance(item.id, forkFacts);
    return {
      ...item,
      referenceEligibility: hosted
        ? {
            eligible: false as const,
            reason: 'destination-visibility-unavailable' as const,
          }
        : {
            eligible: true as const,
            visibility: 'personal-private' as const,
          },
      ...(forkProvenance ? { forkProvenance } : {}),
    };
  });
  return {
    items,
    hasMore:
      historyPage.hasMore || storePage.hasMore || byId.size > items.length,
    ...((hosted || runtimeOnly) && historyPage.nextCursor
      ? { nextCursor: historyPage.nextCursor }
      : {}),
    historyItemCount: historyPage.items.length,
  };
}

/** An inventory item's read-marker version: epoch ms of its `updatedAt`. */
function conversationReadVersion(
  item: Pick<ConversationListItem, 'updatedAt'>,
): number | undefined {
  const version = Date.parse(item.updatedAt);
  return Number.isSafeInteger(version) && version >= 0 ? version : undefined;
}

/**
 * A file conversation id that names exactly one file (#3075 review): the
 * existing id contract (`parseConversationIdSegment`, which keeps ids such
 * as `createChatConversationId`'s `human:tailscale-serve:casey@example.test`
 * and refuses separators, `.`/`..` and control characters including NUL),
 * plus a percent-encoded separator a later decode could turn into one.
 * `undefined` when refused.
 */
const ENCODED_SEPARATOR = /%(?:2f|5c)/i;
function parseFileConversationId(value: string): string | undefined {
  const segment = parseConversationIdSegment(value);
  return segment === null || ENCODED_SEPARATOR.test(segment)
    ? undefined
    : segment;
}

/**
 * A personal file-backed conversation past the inventory window (#3075
 * review): the point read the inventory list would have made, under the same
 * ownership rule (`_listPersonalFileConversationItems` reads the caller's
 * `userId` within each adapter's own resource, skipping a conversation a
 * successor has taken over) and the same version (`updatedAt`). The id must
 * parse as one file name, and the record read must carry exactly that id.
 * Hosted Stations have no file conversations here; another owner's is
 * `undefined`.
 */
async function ownedFileConversationVersion(
  deps: ConversationInventoryDeps,
  authority: SessionReadAuthority,
  requestedId: string,
): Promise<number | undefined> {
  if (isHostedSessionReadAuthority(authority)) return undefined;
  const conversationId = parseFileConversationId(requestedId);
  if (conversationId === undefined) return undefined;
  if (
    deps.sessionConversationReader.successorConversationId?.(conversationId) !==
    undefined
  )
    return undefined;
  for (const [slug, adapter] of deps.memoryAdapters) {
    const conversation = await adapter.getConversation(conversationId);
    if (
      conversation &&
      conversation.id === conversationId &&
      sameOwner(conversation.userId, authority.userId) &&
      (conversation.resourceId || slug) === slug
    )
      return conversationReadVersion(conversation);
  }
  return undefined;
}

/**
 * The agent-conversation version source for read markers (#3075): the
 * caller's own first inventory page (the window the inbox renders), falling
 * back to the authority-checked point read for an older runtime conversation.
 * A conversation the caller cannot read answers no version.
 */
export function createAgentConversationVersionSource(
  deps: ConversationInventoryDeps & {
    sessionConversationReader: Pick<
      SessionMessageReader,
      'readSessionConversation'
    >;
    authorityFor(request: Request): SessionReadAuthority;
    /** The event store's content-version projection. */
    conversationContent: {
      readConversationContentVersions(
        conversationIds: readonly string[],
      ): ReadonlyMap<string, number>;
    };
  },
): AgentConversationVersionSource {
  /**
   * A runtime conversation's content version is its projected content
   * sequence (0 before any readable content); its inventory `updatedAt` also
   * moves on lifecycle bookkeeping, so it bounds the last-viewed record only.
   * A file-backed conversation has no lifecycle events: its own `updatedAt`
   * is its version (`space: 'time'`).
   */
  const versionsOf = (
    items: readonly AgentConversationVersionItem[],
  ): Map<string, AgentConversationVersion> => {
    const runtimeIds = items.flatMap((item) =>
      item.source === 'runtime' ? [item.id] : [],
    );
    const contentVersions =
      deps.conversationContent.readConversationContentVersions(runtimeIds);
    const result = new Map<string, AgentConversationVersion>();
    for (const item of items) {
      const acknowledgeableUntil = conversationReadVersion(item);
      if (acknowledgeableUntil === undefined) continue;
      if (item.source !== 'runtime') {
        result.set(item.id, {
          version: acknowledgeableUntil,
          space: 'time',
          acknowledgeableUntil,
        });
        continue;
      }
      result.set(item.id, {
        version: contentVersions.get(item.id) ?? 0,
        space: 'content',
        acknowledgeableUntil,
      });
    }
    return result;
  };
  return {
    versionsOf,
    async latestVersions(conversationIds, request) {
      const result = new Map<string, AgentConversationVersion>();
      if (conversationIds.length === 0) return result;
      const authority = deps.authorityFor(request);
      // A version uses no fork fact: ask for none of the side chats'.
      const page = await readConversationInventoryPage(
        deps,
        authority,
        { limit: 100, signal: request.signal },
        { includeSideChats: false },
      );
      const wanted = new Set(conversationIds);
      const found: AgentConversationVersionItem[] = page.items.filter((item) =>
        wanted.has(item.id),
      );
      const seen = new Set(found.map((item) => item.id));
      for (const id of wanted) {
        if (seen.has(id)) continue;
        const conversation =
          await deps.sessionConversationReader.readSessionConversation(
            id,
            authority,
          );
        if (conversation) {
          // The point read is the runtime conversation's own record.
          found.push({ ...conversation, source: 'runtime' });
          continue;
        }
        const version = await ownedFileConversationVersion(deps, authority, id);
        if (version !== undefined)
          result.set(id, {
            version,
            space: 'time',
            acknowledgeableUntil: version,
          });
      }
      for (const [id, versions] of versionsOf(found)) result.set(id, versions);
      return result;
    },
  };
}

/**
 * Global conversation lookup — resolves a conversation ID across all agents/projects.
 */
export function createGlobalConversationRoutes(
  memoryAdapters: Map<string, FileMemoryAdapter>,
  storageAdapter: { getConversation(id: string): ConversationRecord | null },
  logger: Logger,
  createMemoryAdapter: ((slug: string) => FileMemoryAdapter) | undefined,
  sessionConversationReader: Pick<
    SessionMessageReader,
    | 'readSessionConversation'
    | 'searchSessionMessages'
    | 'successorConversationId'
    | 'readForkConversation'
  > & {
    listConversationHistoryPage(
      authority: SessionReadAuthority,
      options: {
        limit: number;
        cursor?: string;
        signal?: AbortSignal;
        includeExecutionFlags?: boolean;
      },
    ): Promise<{
      items: ConversationListItem[];
      hasMore: boolean;
      nextCursor?: string;
    }>;
    conversationOpenResolver?: {
      resolve(input: {
        conversation: ConversationListItem;
        authority: SessionReadAuthority;
      }): Promise<ConversationOpenResolution>;
    };
    resolveConversationOpen?(
      conversationId: string,
      authority: SessionReadAuthority,
    ): Promise<ConversationOpenResolution | null>;
    isRuntimeConversation?(conversationId: string): boolean;
    canUserRenameConversation?(
      conversationId: string,
      authority: SessionReadAuthority,
      narrowed: boolean,
    ): boolean;
  },
  getUserId: () => string = () => getCachedUser().alias,
  acknowledgementStore?: ConversationAcknowledgementStore,
  /** See `createConversationRoutes` for the request-scoped authority rule. */
  getSessionReadAuthority?: (request: Request) => SessionReadAuthority,
  forkProvenanceStore?: ConversationForkProvenanceReader,
  /** Remote peers report only their own server-authorized excerpts. */
  searchRemoteMessages?: (
    query: string,
    signal?: AbortSignal,
    /** Whose search this is: a remote read is the bound owner's alone. */
    request?: Request,
  ) => Promise<{
    matches: Array<{
      conversationId: string;
      messageId: string;
      sourceInstanceId?: string;
      sourceInstanceName?: string;
      role: 'user' | 'assistant';
      excerpt: string;
      projectSlug?: string;
      engine?: string;
      agentSlug?: string;
    }>;
    instances: Array<{
      instanceId: string;
      instanceName: string;
      status:
        | 'available'
        | 'empty'
        | 'authentication_required'
        | 'timed_out'
        | 'refused'
        | 'unreachable'
        | 'deferred';
    }>;
    deferredInstanceCount: number;
  }>,
  /**
   * The runtime principal gate. When wired, the open read also reports
   * whether this caller may continue the conversation or start a chat
   * (`callerAccess`); unwired, the field is omitted and clients treat it as
   * unknown.
   */
  principalSecurity?: CurrentRuntimeRequestPrincipalSecurity,
  /**
   * #3075: server-kept read state. When wired, inventory items carry
   * `readState` and an acknowledgement is refused past the conversation's
   * current version. Unwired, items carry no `readState`, never a guessed one.
   */
  readMarkers?: Pick<
    ReadMarkerService,
    'acknowledgeConversation' | 'conversationReadStates'
  >,
  pullRequestsFor?: (
    request: Request,
    items: readonly ConversationListItem[],
  ) => ReadonlyMap<string, NonNullable<ConversationListItem['pullRequests']>>,
  observeWorkspaces?: (
    request: Request,
    items: readonly ConversationListItem[],
  ) => ReadonlyMap<
    string,
    NonNullable<ConversationListItem['observedWorkspace']>
  >,
  /**
   * The Side chats preview. Fork provenance carries the side chat marker only
   * while it is on; absent, or off, these reads do not look at side chats.
   */
  sideChatsPreview?: FeaturePreviewSelector,
  /**
   * The Automation that owns each listed conversation (its dedicated
   * target), as the caller may read it. One read per page; a failure leaves
   * `automation` off every item rather than failing the inventory.
   */
  owningAutomationsFor?: (
    c: Context,
    items: readonly ConversationListItem[],
  ) => Promise<
    ReadonlyMap<string, NonNullable<ConversationListItem['automation']>>
  >,
  discover?: (c: Context) => Promise<Response>,
) {
  const app = new Hono();
  const authorityFor =
    getSessionReadAuthority ?? createRequestAuthorityResolver(getUserId);
  const eventStore = forkProvenanceStore
    ? gateSideChatMarker(
        forkProvenanceStore,
        () =>
          sideChatsPreview?.select({
            enabled: () => true,
            disabled: () => false,
          }) === true,
      )
    : undefined;

  const readSavedForkMetadata = async (
    id: string,
    authority: SessionReadAuthority,
  ) => {
    const saved = sessionConversationReader.readForkConversation?.(
      id,
      authority,
    );
    if (!saved) return saved;
    const stored = await memoryAdapters
      .get(runtimeAgentKey(saved.resourceId))
      ?.getConversation(id);
    if (
      stored &&
      (stored.id !== saved.id ||
        stored.userId !== saved.userId ||
        // The record is stored under the Agent's runtime key, as the fork
        // wrote it: the built-in Agent's differs from its public identity.
        stored.resourceId !== runtimeAgentKey(saved.resourceId) ||
        stored.metadata?.forkContextDigest !== saved.metadata.forkContextDigest)
    )
      throw new ConversationForkContextError(
        'The saved fork record binding is unavailable.',
      );
    const source = stored?.metadata.titleSource;
    const titleSource: ConversationListItem['titleSource'] =
      source === 'user' ||
      source === 'agent' ||
      source === 'generated' ||
      source === 'provider' ||
      source === 'prompt'
        ? source
        : undefined;
    return {
      ...saved,
      title: stored?.title ?? saved.title,
      updatedAt: stored?.updatedAt ?? saved.updatedAt,
      titleSource,
    };
  };

  app.get('/search', async (c) => {
    const parsed = messageSearchQuerySchema.safeParse({
      query: c.req.query('query'),
    });
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: 'Search query must contain at least two characters',
        },
        400,
      );
    }
    const authority = authorityFor(c.req.raw);
    const localMatches =
      sessionConversationReader.searchSessionMessages?.(
        parsed.data.query,
        authority,
        20,
      ) ?? [];
    const remote = searchRemoteMessages
      ? await searchRemoteMessages(
          parsed.data.query,
          c.req.raw.signal,
          c.req.raw,
        )
      : { matches: [], instances: [], deferredInstanceCount: 0 };
    // The local index retains its established rank order. Remote rows are
    // independently capped before this final, cross-instance 20-hit cap.
    const matches = [...localMatches, ...remote.matches].slice(0, 20);
    const instances = [
      {
        instanceId: 'local',
        instanceName: 'This Station',
        status: localMatches.length > 0 ? 'available' : 'empty',
      },
      ...remote.instances,
    ];
    const partial = remote.instances.some(
      (instance) =>
        instance.status !== 'available' && instance.status !== 'empty',
    );
    conversationOps.add(1, {
      operation: 'message_search',
      outcome: partial ? 'partial' : matches.length > 0 ? 'available' : 'empty',
    });
    conversationMessageSearches.add(1, {
      outcome: partial ? 'partial' : matches.length > 0 ? 'available' : 'empty',
    });
    return c.json({
      success: true,
      data: matches.map((match) => ({
        ...match,
        ...(match.agentSlug
          ? { agentSlug: publicAgentIdFromRuntimeKey(match.agentSlug) }
          : {}),
      })),
      instances,
      deferredInstanceCount: remote.deferredInstanceCount,
    });
  });

  // A file-store chat is the caller's own; an engine's chat has its own rule.
  const mayRenameItem = (
    item: ConversationListItem,
    authority: SessionReadAuthority,
    narrowed: boolean,
  ) =>
    item.source === 'store' ||
    sessionConversationReader.canUserRenameConversation?.(
      item.id,
      authority,
      narrowed,
    ) === true;

  // Global conversation-inventory endpoint. Hosted requests read only the
  // cursor-paged, authority-scoped runtime index. Personal requests also
  // expose one bounded, stable compatibility page that combines local file
  // records with indexed runtime records; file stores have no shared cursor.
  app.get('/', async (c) => {
    try {
      // Station Control receives only the compact owner-scoped projection,
      // even when a tool omits or changes the view parameter.
      if (
        c.req.query('view') === 'discovery' ||
        c.req.query('view') === 'review' ||
        stationControlRequestAuthority(c.req.raw)?.kind === 'caller'
      ) {
        if (!discover)
          return c.json(
            { success: false, error: 'Chat discovery unavailable' },
            503,
          );
        return await discover(c);
      }
      const authority = authorityFor(c.req.raw);
      const hosted = isHostedSessionReadAuthority(authority);
      const pageQuery = conversationHistoryPageQuerySchema.safeParse({
        cursor: c.req.query('cursor'),
        limit: c.req.query('limit'),
      });
      if (!pageQuery.success) {
        return c.json(
          { success: false, error: 'Invalid conversation history page' },
          400,
        );
      }
      if (c.req.query('source') === 'store') {
        if (hosted) {
          return c.json(
            { success: false, error: 'File history is personal only' },
            404,
          );
        }
        const { cursor, limit } = pageQuery.data;
        const after = cursor ? parseFileHistoryCursor(cursor) : undefined;
        if (cursor && !after) {
          return c.json(
            { success: false, error: 'Invalid file history cursor' },
            400,
          );
        }
        const adapter =
          memoryAdapters.values().next().value ??
          createMemoryAdapter?.(runtimeAgentKey('station'));
        // An adapter reads an absent person as everyone.
        const page =
          adapter && authority.userId
            ? await _listAllPersonalFileConversations(
                adapter,
                authority.userId,
                limit,
                after,
                sessionConversationReader,
              )
            : { items: [], hasMore: false };
        // When following a runtime sweep, skip a file whose first send
        // created a runtime chat. Continue from the unfiltered page so even
        // a page made up entirely of such files advances the cursor.
        const files =
          c.req.query('excludeRuntime') === 'true'
            ? page.items.filter(
                ({ id }) =>
                  !sessionConversationReader.isRuntimeConversation?.(id),
              )
            : page.items;
        // A fork nobody has written in yet is a file too, and can go on.
        const provenance = eventStore?.readConversationForkProvenanceBatch?.(
          files.map((item) => item.id),
        );
        const items = files.map((item) => {
          const forkProvenance =
            provenance?.get(item.id) ??
            eventStore?.readConversationForkProvenance(item.id);
          return forkProvenance ? { ...item, forkProvenance } : item;
        });
        return c.json({
          success: true,
          data: { ...page, items, ...nextFileHistoryCursor(page) },
        });
      }
      const runtimeOnly = c.req.query('source') === 'runtime';
      if (!hosted && !runtimeOnly && pageQuery.data.cursor) {
        return c.json(
          {
            success: false,
            error: 'Personal history uses one compatibility page',
          },
          400,
        );
      }
      const page = await readConversationInventoryPage(
        { memoryAdapters, sessionConversationReader, eventStore },
        authority,
        { ...pageQuery.data, signal: c.req.raw.signal },
        undefined,
        runtimeOnly,
      );
      conversationOps.add(1, {
        operation: 'history_page',
        outcome: page.historyItemCount > 0 ? 'available' : 'empty',
      });
      const acknowledgementKey = conversationAcknowledgementKey(
        authority,
        acknowledgementStore?.isOwnerDevice,
      );
      // #3075 review: a store that does not decode never takes the
      // conversations down with it. Without the stored fact the item carries
      // no `acknowledgedAt` (no view on record), and its read state below
      // reads as unknown.
      let acknowledgements: ReadonlyMap<string, string> | undefined;
      try {
        acknowledgements = acknowledgementKey
          ? acknowledgementStore?.getMany(
              acknowledgementKey,
              page.items.map((item) => item.id),
            )
          : undefined;
      } catch (error) {
        logger.warn('Conversation acknowledgements unavailable', {
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
      // #3075: the derived answer every surface reads, from the caller's own
      // person key. `acknowledgedAt` stays the inherited stored fact.
      let readStates:
        | ReadonlyMap<
            string,
            ConversationReadState | ConversationReadStateUnavailable
          >
        | undefined;
      try {
        readStates = readMarkers?.conversationReadStates(c, page.items);
      } catch (error) {
        // Unreadable read state is unknown, never "read" and never absent
        // (which reads as "no read state is kept").
        logger.warn('Conversation read state unavailable', {
          error: error instanceof Error ? error.name : 'unknown',
        });
        // The version reported is the inventory's own; nothing finer could
        // be read either.
        readStates = new Map(
          page.items.flatMap((item) => {
            const version = conversationReadVersion(item);
            return version === undefined
              ? []
              : [[item.id, { version, unavailable: true as const }]];
          }),
        );
      }
      const pullRequests = pullRequestsFor?.(c.req.raw, page.items);
      const workspaces = observeWorkspaces?.(c.req.raw, page.items);
      let owningAutomations:
        | ReadonlyMap<string, NonNullable<ConversationListItem['automation']>>
        | undefined;
      try {
        owningAutomations = await owningAutomationsFor?.(c, page.items);
      } catch (error) {
        // An unreadable scheduler is not "no automation": the field is left
        // off, and the conversations are still listed.
        logger.warn('Conversation automations unavailable', {
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
      const mayRename = mayReachRenameRoute(c);
      const data = page.items.map((item) => {
        const acknowledgedAt = acknowledgements?.get(item.id);
        const readState = readStates?.get(item.id);
        const links = pullRequests?.get(item.id);
        const observedWorkspace = workspaces?.get(item.id);
        const automation =
          item.source === 'runtime' && !item.environmentId
            ? owningAutomations?.get(item.id)
            : undefined;
        return {
          ...item,
          ...(links?.length ? { pullRequests: links } : {}),
          ...(observedWorkspace ? { observedWorkspace } : {}),
          ...(automation ? { automation } : {}),
          ...(acknowledgedAt ? { acknowledgedAt } : {}),
          ...(readState ? { readState } : {}),
          canRename:
            mayRename &&
            mayRenameItem(item, authority, isNarrowedDeviceRequest(c.req.raw)),
        };
      });

      conversationOps.add(1, {
        operation: 'inventory_list',
        outcome: data.length > 0 ? 'available' : 'empty',
      });

      return c.json({
        success: true,
        data: {
          items: data,
          ...(runtimeOnly ? { fileHistoryAvailable: !hosted } : {}),
          hasMore: page.hasMore,
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        },
      });
    } catch (error: unknown) {
      // The inventory reader checks the request signal directly and also
      // yields through Node timers, which wrap its reason in an AbortError.
      const { signal } = c.req.raw;
      if (
        signal.aborted &&
        (error === signal.reason ||
          (error instanceof Error &&
            error.name === 'AbortError' &&
            error.cause === signal.reason))
      )
        return new Response(null, { status: 499 });
      return conversationRouteFailure(
        c,
        logger,
        'Failed to load conversation inventory',
        error,
      );
    }
  });

  // Store the exact inventory version that was rendered, rather than a
  // client-clock timestamp. A later provider turn is then unseen again
  // naturally (`updatedAt > acknowledgedAt`) across every surface/restart.
  app.post('/:id/acknowledgement', async (c) => {
    if (!acknowledgementStore) {
      return c.json(
        { success: false, error: 'Acknowledgements unavailable' },
        503,
      );
    }
    const conversationId = c.req.param('id');
    const authority = authorityFor(c.req.raw);

    // Acknowledgements are persisted state too. In hosted mode they are only
    // meaningful for a session the central policy admits; do that check before
    // parsing or writing an acknowledgement so a guessed file conversation
    // remains indistinguishable from one that does not exist.
    if (isHostedSessionReadAuthority(authority)) {
      const sessionConversation =
        authority.tenantExecutionContext && sessionConversationReader
          ? await sessionConversationReader.readSessionConversation(
              conversationId,
              authority,
            )
          : null;
      if (!sessionConversation) {
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      }
    }
    const input = await c.req.json().catch(() => null);
    const body = isRecord(input) ? input : undefined;
    const updatedAt =
      typeof body?.updatedAt === 'string' ? body.updatedAt : undefined;
    const parsedUpdatedAt = updatedAt ? Date.parse(updatedAt) : Number.NaN;
    if (
      !conversationId ||
      conversationId.length > 512 ||
      !updatedAt ||
      !Number.isFinite(parsedUpdatedAt)
    ) {
      return c.json(
        { success: false, error: 'A valid updatedAt is required' },
        400,
      );
    }
    // #3075: the content version the client rendered (`readState.version`).
    // Absent from older clients; anything else must be a version.
    const readVersion = body?.readVersion;
    if (
      readVersion !== undefined &&
      !(
        typeof readVersion === 'number' &&
        Number.isSafeInteger(readVersion) &&
        readVersion >= 0
      )
    ) {
      return c.json(
        { success: false, error: 'readVersion must be a read state version' },
        400,
      );
    }
    // The same key the inventory GET reads (`conversationAcknowledgementKey`):
    // what a person viewed on one device clears it on all of theirs.
    const acknowledgementKey = conversationAcknowledgementKey(
      authority,
      acknowledgementStore?.isOwnerDevice,
    );
    if (!acknowledgementKey) {
      return c.json(
        {
          success: false,
          error: 'Only a person can acknowledge a conversation',
        },
        403,
      );
    }
    if (!readMarkers) {
      acknowledgementStore.acknowledge({
        userId: acknowledgementKey,
        conversationId,
        updatedAt: new Date(parsedUpdatedAt).toISOString(),
      });
      return c.json({ success: true });
    }
    // #3075: the same monotonic write, through the one service that also
    // refuses a version the conversation has not reached (the server does
    // not take the client's word for what it was shown) and moves the
    // caller's own read marker.
    try {
      const outcome = await readMarkers.acknowledgeConversation(
        c,
        conversationId,
        {
          updatedAt,
          ...(readVersion === undefined ? {} : { readVersion }),
        },
        acknowledgementKey,
      );
      if (!outcome)
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      return c.json({
        success: true,
        ...(outcome.state ? { data: outcome.state } : {}),
      });
    } catch (error) {
      if (error instanceof ReadMarkerFutureVersionError)
        return c.json(
          {
            success: false,
            code: error.code,
            error: "That version is past the conversation's current version.",
            latestVersion: error.latestVersion,
          },
          409,
        );
      throw error;
    }
  });

  // Resolve a picker row before a tab exists.  This keeps discovery,
  // lineage/current-child selection, transcript, and recovery under one
  // request-derived authority rather than producing an inventory success and
  // a later Session 404 that the client can accidentally make writable.
  app.get('/:id/open', async (c) => {
    try {
      const id = parseConversationIdSegment(param(c, 'id'));
      if (!id)
        return c.json(
          { success: false, error: 'Invalid conversation identity' },
          400,
        );
      const authority = authorityFor(c.req.raw);
      const resolved =
        await sessionConversationReader.resolveConversationOpen?.(
          id,
          authority,
        );
      if (resolved) {
        const callerAccess = principalSecurity
          ? conversationOpenCallerAccess(c.req.raw, principalSecurity, id)
          : undefined;
        if (resolved.status === 'fork-ready') {
          const saved = await readSavedForkMetadata(id, authority);
          if (!saved)
            return c.json(
              { success: false, error: 'Conversation not found' },
              404,
            );
          return c.json({
            success: true,
            data: {
              ...resolved,
              conversation: {
                ...resolved.conversation,
                title: saved.title,
                updatedAt: saved.updatedAt,
                titleSource: saved.titleSource,
              },
              ...(callerAccess ? { callerAccess } : {}),
            },
          });
        }
        return c.json({
          success: true,
          data: callerAccess ? { ...resolved, callerAccess } : resolved,
        });
      }
      // File-store ownership is not a request principal.  Until it has a
      // principal-aware point-read seam, a guessed id must remain invisible
      // rather than treating record.userId as authority.
      return c.json({ success: false, error: 'Conversation not found' }, 404);
    } catch (error) {
      return conversationRouteFailure(
        c,
        logger,
        'Failed to resolve conversation open state',
        error,
      );
    }
  });

  app.get('/:id', async (c) => {
    try {
      const id = param(c, 'id');
      const authority = authorityFor(c.req.raw);
      const hosted = isHostedSessionReadAuthority(authority);
      // Only enrich an authorized runtime row. Traversing lineage does not
      // need workspace reads at every hop, so point lookups opt in.
      const detail = (item: ConversationListItem) => {
        if (c.req.query('includeWorkspace') !== 'true') return {};
        const pullRequests = pullRequestsFor?.(c.req.raw, [item]).get(item.id);
        const observedWorkspace = observeWorkspaces?.(c.req.raw, [item]).get(
          item.id,
        );
        return {
          ...(pullRequests?.length ? { pullRequests } : {}),
          ...(observedWorkspace ? { observedWorkspace } : {}),
          canRename:
            !hosted &&
            mayReachRenameRoute(c) &&
            mayRenameItem(item, authority, isNarrowedDeviceRequest(c.req.raw)),
        };
      };
      const fork = await readSavedForkMetadata(id, authority);
      if (fork === null)
        return c.json({ success: false, error: 'Conversation not found' }, 404);
      if (fork) {
        const resolution =
          await sessionConversationReader.resolveConversationOpen?.(
            id,
            authority,
          );
        const metadata =
          resolution && resolution.status !== 'fork-ready'
            ? resolution.conversation
            : {
                id: fork.id,
                source: 'store' as const,
                agentSlug: publicAgentIdFromRuntimeKey(fork.resourceId),
                title: fork.title,
                titleSource: fork.titleSource,
                createdAt: fork.createdAt,
                updatedAt: fork.updatedAt,
                ...(typeof fork.metadata.projectSlug === 'string'
                  ? { projectSlug: fork.metadata.projectSlug }
                  : {}),
              };
        return c.json({
          success: true,
          data: {
            ...metadata,
            ...(resolution && resolution.status !== 'fork-ready'
              ? detail(resolution.conversation)
              : {}),
            ...(eventStore
              ? {
                  forkProvenance: eventStore.readConversationForkProvenance(id),
                }
              : {}),
          },
        });
      }

      if (sessionConversationReader.isRuntimeConversation?.(id)) {
        const successorOf =
          sessionConversationReader.successorConversationId?.(id);
        if (successorOf) {
          // Notification links can name an execution Session. Authorize that
          // exact Session before following its conversation.
          const session =
            await sessionConversationReader.readSessionConversation(
              id,
              authority,
            );
          if (session?.id !== successorOf)
            return c.json(
              { success: false, error: 'Conversation not found' },
              404,
            );
        }
        const resolved =
          await sessionConversationReader.resolveConversationOpen?.(
            successorOf ?? id,
            authority,
          );
        if (!resolved)
          return c.json(
            { success: false, error: 'Conversation not found' },
            404,
          );
        return c.json({
          success: true,
          data: {
            ...resolved.conversation,
            ...detail(resolved.conversation),
            agentSlug: publicAgentIdFromRuntimeKey(
              resolved.conversation.agentSlug,
            ),
            ...(eventStore
              ? {
                  forkProvenance: eventStore.readConversationForkProvenance(
                    resolved.conversation.id,
                  ),
                }
              : {}),
          },
        });
      }

      // Try project storage first (has projectId/projectSlug)
      const projectRecord = hosted ? null : storageAdapter.getConversation(id);
      if (projectRecord) {
        return c.json({
          success: true,
          data: {
            ...projectRecord,
            source: 'store' as const,
            agentSlug: publicAgentIdFromRuntimeKey(projectRecord.agentSlug),
            ...(eventStore
              ? {
                  forkProvenance: eventStore.readConversationForkProvenance(id),
                }
              : {}),
          },
        });
      }

      // Fall back to scanning memory adapters.
      //
      // archive#801: the map key names the adapter that answered, not the agent that
      // owns the conversation — an adapter resolves conversations stored under
      // any agent, so with more than one agent registered this reported
      // whichever adapter happened to be iterated first. The dock reopens a
      // cold conversation with the slug returned here, so a mis-attributed
      // lookup relabels the transcript under an agent that never produced it
      // and sends the next turn to that agent's model. The record's own
      // `resourceId` (written by `ensureChatConversation`) is the owner.
      for (const [slug, adapter] of hosted ? [] : memoryAdapters) {
        const conv = await adapter.getConversation(id);
        if (conv) {
          return c.json({
            success: true,
            data: {
              id: conv.id,
              source: 'store' as const,
              agentSlug: publicAgentIdFromRuntimeKey(conv.resourceId || slug),
              title: conv.title,
              ...(eventStore
                ? {
                    forkProvenance:
                      eventStore.readConversationForkProvenance(id),
                  }
                : {}),
            },
          });
        }
      }

      const sessionConversation =
        await sessionConversationReader?.readSessionConversation(id, authority);
      if (sessionConversation) {
        conversationOps.add(1, {
          operation: 'history_lookup',
          source: 'orchestration',
          outcome: 'found',
        });
        return c.json({
          success: true,
          data: {
            ...sessionConversation,
            agentSlug: publicAgentIdFromRuntimeKey(
              sessionConversation.agentSlug,
            ),
            ...(eventStore
              ? {
                  forkProvenance: eventStore.readConversationForkProvenance(id),
                }
              : {}),
          },
        });
      }

      conversationOps.add(1, {
        operation: 'history_lookup',
        source: 'all',
        outcome: 'not_found',
      });
      return c.json({ success: false, error: 'Conversation not found' }, 404);
    } catch (error: unknown) {
      return conversationRouteFailure(
        c,
        logger,
        'Failed to lookup conversation',
        error,
      );
    }
  });

  return app;
}
