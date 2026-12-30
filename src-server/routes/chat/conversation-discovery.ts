import type {
  ConversationDiscoveryPage,
  ConversationListItem,
} from '@kontourai/station-contracts/orchestration';
import { isHostedSessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { Context } from 'hono';
import { z } from 'zod/v3';
import type { FileMemoryAdapter } from '../../adapters/file/memory-adapter.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import { publicAgentIdFromRuntimeKey } from '../../services/agents/runtime-agent-identity.js';
import {
  ownerIdsFor,
  sameOwner,
} from '../../services/identity/operator-owner.js';
import {
  conversationAcknowledgementKey,
  PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY,
} from '../../services/orchestration/conversation-acknowledgement-store.js';
import { decodeConversationHistoryCursor } from '../../services/orchestration/conversation-history-read-service.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import { automationChatHeldFromRequest } from '../automation-chat-held-refusal.js';
import {
  type ConversationReferenceReadDeps,
  createConversationReadAdmission,
} from './conversation-reference-read.js';
import {
  type createConversationWorkStateRoutes,
  inSettlementScope,
} from './conversation-work-state.js';

const querySchema = z
  .object({
    view: z.enum(['discovery', 'review']),
    agent: z.string().trim().min(1).max(512).optional(),
    source: z.enum(['runtime', 'store']).optional(),
    inboxState: z.enum(['open', 'settled']).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
    cursor: z.string().min(1).max(8192).optional(),
  })
  .strict();

const position = z
  .object({
    runtime: z.string().min(1).max(4096).optional(),
    store: z
      .object({
        id: z.string().min(1),
        updatedAt: z.string().datetime({ offset: true }),
      })
      .strict()
      .optional(),
  })
  .strict();

function resume(cursor?: string): z.infer<typeof position> | undefined {
  if (!cursor) return {};
  try {
    const parsed = position.parse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')),
    );
    if (parsed.runtime) decodeConversationHistoryCursor(parsed.runtime);
    return parsed.runtime || parsed.store ? parsed : undefined;
  } catch {
    return undefined;
  }
}

type Candidate = Pick<
  ConversationListItem,
  | 'id'
  | 'title'
  | 'agentSlug'
  | 'projectSlug'
  | 'updatedAt'
  | 'source'
  | 'hasActiveTurn'
>;
type Settlement = Parameters<typeof createConversationWorkStateRoutes>[0];

/** Only the caller's inventory. Transcript and settlement admission are independent observations. */
export function createConversationDiscovery(deps: {
  read: ConversationReferenceReadDeps;
  localEnvironmentId(): string;
  memory(): Pick<FileMemoryAdapter, 'queryConversations'> | undefined;
  sessions: Pick<
    OrchestrationService,
    | 'listConversationHistoryPage'
    | 'isRuntimeConversation'
    | 'successorConversationId'
    | 'canUserReadConversation'
  >;
  inbox: Pick<
    Settlement,
    | 'canReview'
    | 'canReviewChat'
    | 'defaultToolsCaller'
    | 'delegatedBy'
    | 'preview'
    | 'isOwnerDevice'
    | 'current'
    | 'canRead'
    | 'awaitsPerson'
    | 'store'
  >;
}) {
  const admit = createConversationReadAdmission(deps.read);
  return async (c: Context) => {
    c.header('Cache-Control', 'private, no-store');
    const request = c.req.raw;
    const local = deps.localEnvironmentId();
    const control = stationControlRequestAuthority(request);
    const caller = control?.kind === 'caller' ? control.caller : undefined;
    const authority = deps.read.authorityFor(request);
    const current = () =>
      !request.signal.aborted &&
      deps.inbox.current(request) &&
      deps.localEnvironmentId() === local;
    const denied = () =>
      c.json(
        {
          success: false,
          error: 'Chat inventory unavailable for this caller.',
        },
        403,
      );
    if (!current() || !authority.userId || control?.kind === 'caller-less')
      return denied();

    const parsed = querySchema.safeParse(c.req.query());
    const after = parsed.success && resume(parsed.data.cursor);
    if (!parsed.success || !after)
      return c.json(
        { success: false, error: 'Invalid chat discovery page.' },
        400,
      );
    const { view, agent, limit } = parsed.data;
    const review = view === 'review';
    if (
      review &&
      (control ||
        agent ||
        parsed.data.source ||
        parsed.data.inboxState ||
        after.store)
    )
      return denied();
    const source = review ? 'runtime' : parsed.data.source;
    const inboxState = review ? 'open' : parsed.data.inboxState;
    const hosted = isHostedSessionReadAuthority(authority);
    if (hosted && source === 'store')
      return c.json(
        { success: false, error: 'File history is personal only' },
        404,
      );

    const enabled = () =>
      deps.inbox.preview.select({ enabled: () => true, disabled: () => false });
    const key =
      enabled() &&
      conversationAcknowledgementKey(authority, deps.inbox.isOwnerDevice);
    if (inboxState && !key) {
      if (enabled()) return denied();
      return c.json(
        {
          success: false,
          code: 'feature_preview_disabled',
          previewId: 'conversation-resolution',
          error:
            'Enable Open and Settled inbox in Settings → Advanced → Feature previews.',
        },
        404,
      );
    }
    const mayReview = () =>
      key === PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY &&
      deps.inbox.canReview?.(request) === true &&
      !!deps.inbox.canReviewChat;
    if (review && !mayReview()) return denied();
    const settled = inboxState && key ? deps.inbox.store.read(key) : undefined;
    const matches = (id: string) =>
      !settled || Object.hasOwn(settled, id) === (inboxState === 'settled');
    const sources: ConversationDiscoveryPage['sources'] = [];
    const runtime: Candidate[] = [];
    const files: Candidate[] = [];
    const positions = new WeakMap<Candidate, string>();
    let incomplete = false;
    if (source !== 'store') {
      sources.push('runtime');
      // The storage cursor can point past a refused or filtered row. Keep it
      // server-side and return only positions belonging to visible summaries.
      let cursor = after.runtime;
      let batchSize = Math.max(10, limit + 1);
      while (runtime.length <= limit) {
        const before = runtime.length;
        const page = await deps.sessions.listConversationHistoryPage(
          authority,
          {
            cursor,
            limit: batchSize,
            signal: request.signal,
            agentSlug: agent,
            onPosition: (item, value) => positions.set(item, value),
          },
        );
        if (!current()) return denied();
        for (const item of page.items) {
          if (
            // Local starts also carry their Station ID. Older local records
            // have no stamp. A peer's ID never resolves against this Inbox.
            (item.environmentId && item.environmentId !== local) ||
            !matches(item.id) ||
            !deps.sessions.canUserReadConversation(item.id, authority) ||
            (review &&
              (item.controlMode === 'read-only-attached' ||
                !deps.inbox.canReviewChat?.(item.id, authority)))
          )
            continue;
          runtime.push(item);
          if (runtime.length > limit) break;
        }
        if (runtime.length > limit || !page.hasMore) break;
        // A long run of imported or settled chats could otherwise require
        // dozens of history queries to fill one page. Only widen sparse scans.
        if ((runtime.length - before) * 2 < batchSize) batchSize = 100;
        if (!page.nextCursor || cursor === page.nextCursor) {
          incomplete = true;
          break;
        }
        cursor = page.nextCursor;
      }
    }
    if (!hosted && source !== 'runtime') {
      const adapter = deps.memory();
      if (!adapter) incomplete = true;
      else {
        sources.push('store');
        const rows = await adapter.queryConversations({
          userId: authority.userId,
          userIds: [...ownerIdsFor(authority.userId)],
        });
        if (!current()) return denied();
        const last = after.store;
        for (const row of rows) {
          if (!sameOwner(row.userId, authority.userId) || !matches(row.id))
            continue;
          if (
            last &&
            (row.updatedAt > last.updatedAt ||
              (row.updatedAt === last.updatedAt && row.id >= last.id))
          )
            continue;
          const agentSlug = publicAgentIdFromRuntimeKey(row.resourceId);
          if (agent && agentSlug !== agent) continue;
          if (deps.sessions.successorConversationId(row.id)) continue;
          // The runtime owns a mirrored chat, even on later pages.
          if (
            deps.sessions.isRuntimeConversation(row.id) &&
            (!source ||
              !deps.sessions.canUserReadConversation(row.id, authority))
          )
            continue;
          files.push({
            id: row.id,
            title: row.title,
            agentSlug,
            projectSlug:
              typeof row.metadata?.projectSlug === 'string'
                ? row.metadata.projectSlug
                : undefined,
            updatedAt: row.updatedAt,
            source: 'store',
          });
        }
        files.sort(
          (a, b) =>
            b.updatedAt.localeCompare(a.updatedAt) ||
            (a.id > b.id ? -1 : a.id < b.id ? 1 : 0),
        );
      }
    }
    // Stable merge retains the runtime's thread-id tie break and the file
    // store's id tie break. Each source advances by exactly what we emitted.
    const rows = [...runtime, ...files.slice(0, limit + 1)].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    for (const item of page) {
      if (item.source === 'store')
        after.store = { id: item.id, updatedAt: item.updatedAt };
      else {
        const position = positions.get(item);
        if (!position)
          return c.json(
            {
              success: false,
              error: 'Chat history changed. List chats again.',
            },
            503,
          );
        after.runtime = position;
      }
    }
    const stillVisible = () =>
      page.every(
        (item) =>
          item.source !== 'runtime' ||
          (deps.sessions.canUserReadConversation(item.id, authority) &&
            (!review || deps.inbox.canReviewChat?.(item.id, authority))),
      );
    const continuation = hasMore
      ? { nextCursor: Buffer.from(JSON.stringify(after)).toString('base64url') }
      : {};
    if (review) {
      if (!current() || !enabled() || !mayReview() || !stillVisible())
        return denied();
      if (incomplete)
        return c.json(
          { success: false, error: 'Chat review is incomplete.' },
          503,
        );
      return c.json({
        success: true,
        data: {
          view: 'review',
          items: page.map(({ id, title, updatedAt, projectSlug }) => ({
            id,
            title,
            updatedAt,
            projectSlug,
          })),
          hasMore,
          ...continuation,
        },
      });
    }
    const items: ConversationDiscoveryPage['items'] = [];
    for (const item of page) {
      const {
        id,
        title,
        agentSlug,
        projectSlug,
        updatedAt,
        source,
        hasActiveTurn,
      } = item;
      const canRead =
        !admit(caller, id).refusal &&
        !automationChatHeldFromRequest(
          deps.read.automationChatHold,
          request,
          id,
        );
      const canSettle =
        !!caller &&
        !!key &&
        inSettlementScope(deps.inbox, request, id) &&
        (source === 'runtime' || (await deps.inbox.canRead(id, authority))) &&
        !(await deps.inbox.awaitsPerson?.(id, authority));
      items.push({
        id,
        title: title?.slice(0, 160) ?? null,
        agentSlug,
        projectSlug: projectSlug ?? null,
        updatedAt,
        source,
        hasActiveTurn,
        canRead,
        canSettle,
      });
    }
    if (!current() || (key && !enabled()) || !stillVisible()) return denied();
    const data: ConversationDiscoveryPage = {
      currentChat: caller
        ? {
            id:
              caller.conversationId ??
              deps.read.conversationIdOf(caller.sessionId),
            projectSlug: caller.projectSlug ?? null,
          }
        : null,
      sources,
      items,
      hasMore,
      coverage: hasMore || incomplete ? 'partial' : 'complete',
      ...continuation,
    };
    return c.json({ success: true, data });
  };
}
