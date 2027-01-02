import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { ProviderSession } from '../../providers/adapter-shape.js';
import { publicAgentIdFromRuntimeKey } from '../agents/runtime-agent-identity.js';
import type {
  HistoryQuery,
  HistorySelection,
} from './conversation-history-query.js';
import { derivedConversationTitle } from './conversation-title.js';
import type { ConversationTurnActivityProjection } from './conversation-turn-activity.js';
import type { ConversationHistoryCursor, EventStore } from './event-store.js';
import {
  projectRequestAnswerability,
  type SessionAnswerabilityObservation,
} from './open-requests.js';
import { hasActiveOwnedWork } from './session-summary-facts.js';

const CONVERSATION_HISTORY_PAGE_MAX = 100;

export interface ConversationHistoryPage {
  items: ConversationListItem[];
  hasMore: boolean;
  nextCursor?: string;
}

interface HistoryInput {
  /** Discovery merges two sources and must resume after the last returned row. */
  onPosition?: (item: ConversationListItem, cursor: string) => void;
  includeExecutionFlags?: boolean;
  authority: SessionReadAuthority;
  limit: number;
  cursor?: string;
  agentSlug?: string;
  signal?: AbortSignal;
}

type RankedHistory = Awaited<ReturnType<EventStore['rankConversationHistory']>>;
type HistoryFacts = Awaited<ReturnType<EventStore['conversationHistoryFacts']>>;

interface ConversationHistoryRecordPage {
  records: ReturnType<EventStore['listConversationHistoryPage']>['records'];
  hasMore: boolean;
  nextCursor?: string;
}

function conversationProjectionKey(item: ConversationListItem): string {
  return JSON.stringify([item.environmentId ?? '', item.id]);
}

/** Keep the newest child Session for each Environment-owned conversation. */
export function deduplicateConversationItems(
  items: ConversationListItem[],
): ConversationListItem[] {
  const byConversation = new Map<string, ConversationListItem>();
  for (const item of items) {
    const key = conversationProjectionKey(item);
    const current = byConversation.get(key);
    if (!current || item.updatedAt > current.updatedAt) {
      byConversation.set(key, item);
    }
  }
  return [...byConversation.values()].sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
}

export class ConversationHistoryReadService {
  constructor(
    private readonly options: {
      eventStore: EventStore;
      ownerUserIdsFor?: (authority: SessionReadAuthority) => readonly string[];
      canReadSession: (
        threadId: string,
        authority: SessionReadAuthority,
      ) => boolean;
      hydratePersistedSession: (
        threadId: string,
      ) => ProviderSession | undefined;
      loadedSessionForThread: (threadId: string) => ProviderSession | undefined;
      observeAnswerability: (
        threadId: string,
        provider: string | undefined,
        observedAt: string,
      ) => SessionAnswerabilityObservation;
      /**
       * #2309: the conversation activity projection. When it answers, the
       * item's `hasActiveTurn` is ITS open turn — a conversation-wide fold
       * over every committed event, not the 1,000-event tail below, which
       * reads a turn with more events than that as not running.
       */
      activityProjection?: Pick<
        ConversationTurnActivityProjection,
        'threadsNeedingSeed' | 'primeHistory' | 'readConversation'
      >;
    },
  ) {}

  private query(input: HistoryInput): HistoryQuery | undefined {
    input.signal?.throwIfAborted();
    if (
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > CONVERSATION_HISTORY_PAGE_MAX
    ) {
      throw new Error('Conversation history page limit is invalid');
    }
    this.options.eventStore.assertConversationHistoryReady();
    const tenantId =
      input.authority.mode === 'hosted'
        ? input.authority.tenantExecutionContext?.tenantId
        : undefined;
    if (input.authority.mode === 'hosted' && !tenantId) {
      return undefined;
    }
    const ownerUserIds =
      input.authority.mode === 'personal'
        ? this.options.ownerUserIdsFor?.(input.authority)
        : undefined;
    return {
      ownerUserId: input.authority.userId,
      ...(ownerUserIds
        ? { ownerUserIds: [...new Set(ownerUserIds)].sort() }
        : {}),
      ...(tenantId ? { tenantId } : {}),
      ...(input.agentSlug ? { agentSlug: input.agentSlug } : {}),
      ...(input.authority.mode === 'hosted' ? { requireBound: true } : {}),
      limit: input.limit,
      ...(input.cursor
        ? { cursor: decodeConversationHistoryCursor(input.cursor) }
        : {}),
    };
  }

  readPage(input: HistoryInput): ConversationHistoryRecordPage {
    const query = this.query(input);
    if (!query) return { records: [], hasMore: false };
    return this.authorize(
      input,
      this.options.eventStore.listConversationHistoryPage(query),
    );
  }

  private authorize(
    input: HistoryInput,
    page: RankedHistory['page'],
    persisted?: Map<string, ProviderSession>,
  ): ConversationHistoryRecordPage {
    const records = page.records.filter((record) => {
      const session = this.options.hydratePersistedSession(record.threadId);
      if (session) persisted?.set(record.threadId, session);
      return this.options.canReadSession(record.threadId, input.authority);
    });
    return {
      records,
      hasMore: page.hasMore,
      ...(page.hasMore && page.nextCursor
        ? { nextCursor: encodeCursor(page.nextCursor) }
        : {}),
    };
  }

  async list(input: HistoryInput): Promise<ConversationHistoryPage> {
    const { eventStore, activityProjection } = this.options;
    const deadline = performance.now() + 10_000;
    do {
      const query = this.query(input);
      if (!query) return { items: [], hasMore: false };
      const ranked = await eventStore.rankConversationHistory(
        query,
        input.signal,
      );
      const current = () =>
        eventStore.historyCurrent(ranked, input.signal) &&
        JSON.stringify(query) === JSON.stringify(this.query(input));
      if (!current()) continue;
      // `current` covers the provider rows. Only the live model and
      // authority must be looked up again after an await.
      const persisted = new Map<string, ProviderSession>();
      const page = this.authorize(input, ranked.page, persisted);
      if (!page.records.length)
        return {
          items: [],
          hasMore: page.hasMore,
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        };

      const { records, lineage } = this.select(page, persisted, ranked.lineage);
      const cold =
        activityProjection?.threadsNeedingSeed([...lineage.keys()]) ?? [];
      const facts = await eventStore.conversationHistoryFacts(
        { records, cold },
        input.signal,
      );
      if (!current()) continue;
      if (
        activityProjection &&
        cold.length &&
        !(await this.primeActivity({
          activityProjection,
          cold,
          facts,
          lineage,
          deadline,
          current,
          signal: input.signal,
        }))
      )
        continue;
      const result = await this.project(input, page, facts, persisted);
      if (result && current()) return result;
    } while (performance.now() < deadline);
    throw new Error('Conversation history changed throughout the read');
  }

  private select(
    page: ConversationHistoryRecordPage,
    persisted: ReadonlyMap<string, ProviderSession>,
    families: RankedHistory['lineage'],
  ) {
    // Only select tails and activity for conversations admitted by the live ACL.
    const lineage = new Map<
      string,
      { conversationId: string; sessionIds: string[] }
    >();
    const records: HistorySelection['records'][number][] = [];
    for (const { threadId, conversationId, environmentId } of page.records) {
      const base =
        this.options.loadedSessionForThread(threadId) ??
        persisted.get(threadId);
      if (!base) continue;
      records.push({
        threadId,
        conversationId,
        environmentId,
        status: base.status,
        controlMode: base.controlMode,
      });
      const family = families.get(threadId);
      if (family) for (const id of family.sessionIds) lineage.set(id, family);
    }
    return { records, lineage };
  }

  // An active stream can advance while a large page folds. Refresh only
  // its cold seeds, so a single delta cannot restart every tail read.
  private async primeActivity({
    activityProjection,
    cold,
    facts,
    lineage,
    deadline,
    current,
    signal,
  }: {
    activityProjection: Pick<
      ConversationTurnActivityProjection,
      'threadsNeedingSeed' | 'primeHistory'
    >;
    cold: string[];
    facts: HistoryFacts;
    lineage: RankedHistory['lineage'];
    deadline: number;
    current: () => boolean;
    signal?: AbortSignal;
  }) {
    let pending = cold;
    let batch = facts;
    for (;;) {
      const stale = this.options.eventStore.staleHistorySeeds(
        batch.activity,
        activityProjection.threadsNeedingSeed(pending),
      );
      for (const id of stale) batch.activity.delete(id);
      activityProjection.primeHistory(batch.activity, lineage);
      if (!stale.length) return true;
      if (performance.now() >= deadline) return false;
      pending = stale;
      batch = await this.options.eventStore.conversationHistoryFacts(
        { records: [], cold: pending },
        signal,
      );
      if (!current()) return false;
    }
  }

  private async project(
    input: HistoryInput,
    page: ConversationHistoryRecordPage,
    facts: HistoryFacts,
    persisted: ReadonlyMap<string, ProviderSession>,
  ): Promise<ConversationHistoryPage | undefined> {
    const observedAt = new Date().toISOString();
    const ownedWorkByThread = this.options.eventStore.resolveOwnedActivities(
      facts.owned,
    );
    const sessionItems: Array<{
      threadId: string;
      item: ConversationListItem;
    }> = [];
    for (const record of page.records) {
      // Yield between live permission, answerability and activity observations.
      await yieldToEventLoop(undefined, { signal: input.signal });
      if (!this.options.canReadSession(record.threadId, input.authority))
        continue;
      const session =
        this.options.loadedSessionForThread(record.threadId) ??
        persisted.get(record.threadId);
      if (!session) continue;
      const summary = facts.tails.get(record.threadId);
      if (
        !summary ||
        summary.status !== session.status ||
        summary.controlMode !== (session.controlMode ?? 'station-owned')
      )
        return undefined;
      const delegationTitle =
        record.titleSource === 'user'
          ? undefined
          : derivedConversationTitle(summary.delegationTitle);
      const owned = ownedWorkByThread.get(record.threadId);
      const item: ConversationListItem = {
        id: record.conversationId,
        source: 'runtime',
        ...(input.includeExecutionFlags
          ? { archived: summary.archived, delegated: summary.delegated }
          : {}),
        // A personal pre-agent record is authorized before it reaches this
        // projection; Station is its explicit compatibility presentation.
        agentSlug: publicAgentIdFromRuntimeKey(record.agentSlug ?? 'station'),
        title: delegationTitle ?? record.title,
        // #4266: where the title came from, so a client can tell a
        // generated or start-supplied title from a prompt-derived one.
        ...(delegationTitle
          ? { titleSource: 'provider' as const }
          : record.titleSource
            ? { titleSource: record.titleSource }
            : {}),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        messageCount: record.messageCount,
        mutable: false,
        // Like the full summary, answerability uses the Session's own
        // lifecycle before any running child decorates its displayed state.
        answerability: projectRequestAnswerability({
          ...this.options.observeAnswerability(
            record.threadId,
            session.provider,
            observedAt,
          ),
          lifecycleState: summary.lifecycleState,
        }),
        controlMode: summary.controlMode,
        provider: session.provider,
      };
      const model = summary.model ?? session.model;
      if (model) item.model = model;
      const acceptedModel = facts.accepted.get(record.threadId);
      if (acceptedModel) item.acceptedModel = acceptedModel;
      if (record.environmentId) item.environmentId = record.environmentId;
      if (summary.projectSlug) item.projectSlug = summary.projectSlug;
      item.lifecycleState =
        owned && hasActiveOwnedWork(owned) ? 'running' : summary.lifecycleState;
      if (summary.lifecycleChangedAt)
        item.lifecycleChangedAt = summary.lifecycleChangedAt;
      const ran = facts.providers.get(record.conversationId);
      if (ran?.length) item.executionProviders = ran;
      if (summary.pendingReview !== undefined)
        item.pendingReview = summary.pendingReview;
      const activity = this.options.activityProjection?.readConversation(
        record.conversationId,
      );
      if (activity) {
        item.activity = activity;
        item.hasActiveTurn = activity.openTurn !== undefined;
      } else if (summary.hasActiveTurn !== undefined)
        item.hasActiveTurn = summary.hasActiveTurn;
      input.onPosition?.(
        item,
        encodeCursor({
          threadId: record.threadId,
          updatedAt: record.updatedAt,
        }),
      );
      sessionItems.push({ threadId: record.threadId, item });
    }
    const items = deduplicateConversationItems(
      sessionItems
        .filter(({ threadId }) =>
          this.options.canReadSession(threadId, input.authority),
        )
        .map(({ item }) => item),
    );
    return {
      items,
      hasMore: page.hasMore,
      ...(page.hasMore && page.nextCursor
        ? { nextCursor: page.nextCursor }
        : {}),
    };
  }
}

function encodeCursor(cursor: ConversationHistoryCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeConversationHistoryCursor(
  value: string,
): ConversationHistoryCursor {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.updatedAt !== 'string' ||
      typeof parsed.threadId !== 'string' ||
      Number.isNaN(Date.parse(parsed.updatedAt)) ||
      parsed.threadId.length === 0 ||
      parsed.threadId.length > 512
    ) {
      throw new Error('invalid');
    }
    return { updatedAt: parsed.updatedAt, threadId: parsed.threadId };
  } catch {
    throw new Error('Conversation history cursor is invalid');
  }
}
