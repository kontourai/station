import {
  type ChildWorkItem,
  isReportableChildWorkModelId,
} from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import {
  useConversationInventoryQuery,
  useOrchestrationSessionsQuery,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import {
  type ComponentProps,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/Button';
import {
  backgroundTaskElapsedMs,
  TaskRow,
} from '../components/chat-dock/backgroundTaskRows';
import { DisclosureToggle } from '../components/DisclosureToggle';
import { LinkGlyph } from '../components/icons/Glyph';
import { WorkGroupLabel } from '../components/inbox-row/WorkGroupLabel';
import { AttachedNotice, Empty, SkeletonBlock } from '../components/state';
import { LiveStatusGlyph } from '../components/status/LiveStatusGlyph';
import type { StationConnection } from '../connections/station-connection';
import { useAgents } from '../contexts/AgentsContext';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useClientBootstrapReadiness } from '../contexts/AuthorityPersistenceContext';
import { backgroundTaskEntryFromChildWork } from '../contexts/background-tasks-store';
import { ModelNameContext } from '../contexts/ModelNameContext';
import { useNavigation } from '../contexts/NavigationContext';
import { useShowSurface } from '../contexts/useShowSurface';
import { ensureOrchestrationEventStream } from '../hooks/orchestration/ensureOrchestrationEventStream';
import { useCatalogModelLabel } from '../hooks/useCatalogModelLabel';
import { useChatAgents } from '../hooks/useChatAgentCounts';
import { useCoarseNow } from '../hooks/useCoarseNow';
import { useElapsedClock } from '../hooks/useElapsedClock';
import { useListLayout } from '../hooks/useListLayout';
import { sessionIconAgent } from '../utils/sessionDisplay';
import { ChildWorkRow } from './agents/ChildWorkRow';
import { agentCounts } from './agents/chatRollup';
import {
  type ChildWorkRowModel,
  emptyStateFor,
  subagentNoticeFor,
  threadInChat,
} from './agents/childWorkSelectors';
import { DelegateBranches } from './agents/DelegateKeptWork';
import { DelegateOutcome } from './agents/DelegateOutcome';
import { useOpenChildWork } from './agents/useOpenChildWork';
import './agents/AgentsWorkspacePane.css';

// A request is useful when there is no observation, but it must remain
// distinguishable from the model the engine actually reported.
function delegateModel(session: OrchestrationSessionSummary | undefined) {
  const reported = session?.reportedModel?.trim();
  if (reported && isReportableChildWorkModelId(reported))
    return { id: reported, configured: false };
  const configured = session?.effectiveModel?.trim() || session?.model?.trim();
  if (configured && isReportableChildWorkModelId(configured))
    return { id: configured, configured: true };
}

function AgentSection({
  label,
  rows,
  children,
  showHeading,
}: {
  label: 'Active' | 'Finished';
  rows: ChildWorkRowModel[];
  children: ReactNode;
  showHeading: boolean;
}) {
  const [folded, setFolded] = useState(false);
  if (!rows.length) return null;
  const active = label === 'Active';
  const highlights = agentCounts(rows).parts.filter(
    (part) => part.key === 'needs-you' || part.key === 'failed',
  );
  const expanded = !showHeading || !folded;
  return (
    <section className="agents-pane__section">
      {showHeading && (
        <h3>
          <DisclosureToggle
            expanded={expanded}
            onToggle={() => setFolded(!folded)}
          >
            <LiveStatusGlyph
              kind={active ? 'working' : 'archived'}
              animate={false}
            />
            <WorkGroupLabel label={label} count={rows.length} />
            {highlights.map((part) => (
              <span key={part.key} data-count={part.key}>
                {part.text}
              </span>
            ))}
          </DisclosureToggle>
        </h3>
      )}
      {expanded && children}
    </section>
  );
}

const EMPTY_SESSIONS: OrchestrationSessionSummary[] = [];

/**
 * A row's elapsed time ticks in the row, and only while it runs: the shared
 * clock re-rendered the whole pane, every row included, each second.
 */
function TickingTaskRow(
  props: Omit<ComponentProps<typeof TaskRow>, 'elapsedMs'>,
) {
  const now = useElapsedClock(props.entry.state === 'running');
  return (
    <TaskRow {...props} elapsedMs={backgroundTaskElapsedMs(props.entry, now)} />
  );
}

function TickingChildWorkRow(props: ComponentProps<typeof ChildWorkRow>) {
  const now = useElapsedClock(props.row.item.status === 'running');
  return (
    <ChildWorkRow
      {...props}
      now={props.row.item.status === 'running' ? now : props.now}
    />
  );
}

/**
 * `station` scopes the pane to the chat's own Station when it is hosted as
 * that chat's sheet: a peer chat's work lives on the peer, and child-task
 * controls outside the peer conversation protocol stay unavailable there.
 * The region pane passes nothing and reads this host.
 */
export function AgentsWorkspacePane(props: AgentsPaneProps = {}) {
  // In a chat's sheet the chat already names its models.
  return useContext(ModelNameContext) ? (
    <AgentsPane {...props} />
  ) : (
    <AgentsPaneWithLoadedNames {...props} />
  );
}

function AgentsPaneWithLoadedNames(props: AgentsPaneProps) {
  const { resolveModelLabel } = useCatalogModelLabel();
  return (
    <ModelNameContext.Provider value={resolveModelLabel}>
      <AgentsPane {...props} />
    </ModelNameContext.Provider>
  );
}

interface AgentsPaneProps {
  station?: StationConnection;
  chatId?: string;
  runningFor?: string;
  onNavigate?: () => void;
}

function AgentsPane({
  chatId,
  station,
  runningFor,
  onNavigate,
}: AgentsPaneProps) {
  const { ref, layout } = useListLayout();
  const activeChat = useNavigation((state) => state.activeChat);
  const { apiBase } = useApiBase();
  const agents = useAgents();
  const showSurface = useShowSurface();
  const sessionsQuery = useOrchestrationSessionsQuery(
    station ? { readTarget: station } : undefined,
  );
  const sessions = sessionsQuery.data ?? EMPTY_SESSIONS;
  const { chatKey, view, input, global, tools } = useChatAgents(
    runningFor ?? chatId ?? activeChat ?? null,
    sessions,
    station ?? apiBase,
    !!runningFor,
  );
  const relativeNow = useCoarseNow(undefined, {
    enabled:
      !runningFor &&
      (view.finished.length > 0 ||
        view.running.some((row) => row.endedAtMs !== undefined)),
  });
  const [expandedChat, setExpandedChat] = useState<string>();
  const expanded = !!chatKey && expandedChat === chatKey;
  // #2307, the mechanism ChatDock uses: register this authority's client
  // with the stream so read-model facts (a new delegate's first turn) reach
  // the sessions query this pane reads, with or without a dock mounted.
  const queryClient = useQueryClient();
  const bootstrap = useClientBootstrapReadiness();
  const streamAuthorityKey = bootstrap.authorityKey;
  useEffect(() => {
    // A peer chat's own dock already streams that Station.
    if (station || bootstrap.status !== 'settled') return;
    return ensureOrchestrationEventStream(
      apiBase,
      queryClient,
      streamAuthorityKey,
      false,
      bootstrap.sharedRealtime,
    );
  }, [
    station,
    apiBase,
    queryClient,
    streamAuthorityKey,
    bootstrap.status,
    bootstrap.sharedRealtime,
  ]);

  // A cached inventory can predate agents started while this pane was closed.
  const refetch = useRef(sessionsQuery.refetch);
  refetch.current = sessionsQuery.refetch;
  useEffect(() => {
    if (chatKey) void refetch.current?.();
  }, [chatKey]);
  const inChat = useMemo(
    () => (chatKey ? threadInChat(input, chatKey) : undefined),
    [input, chatKey],
  );
  const subagentNotice = chatKey
    ? subagentNoticeFor({
        provider: input.chatFacts?.(chatKey).provider,
        observed: Object.entries(global.observability)
          .filter(([thread]) => inChat?.(thread))
          .map(([, fact]) => fact),
      })
    : undefined;
  const navigate = useOpenChildWork(sessions);
  function open(item: ChildWorkItem, title: string) {
    onNavigate?.();
    navigate(item, title);
  }
  const sessionByThread = useMemo(
    () => new Map(sessions.map((session) => [session.threadId, session])),
    [sessions],
  );
  // The conversation list the chat inbox keeps: read when it is already
  // here, never requested for this pane.
  const { data: conversations } = useConversationInventoryQuery({
    enabled: false,
    ...(station ? { readTarget: station } : {}),
  });
  const inventoryByConversation = useMemo(
    () =>
      new Map(
        conversations?.map((conversation) => [conversation.id, conversation]),
      ),
    [conversations],
  );

  const readsHost =
    !station || (station.routeKind === 'host' && station.isCurrent());
  function renderRow(row: ChildWorkRowModel) {
    const delegated = row.item.producer === 'station-delegate';
    const session =
      delegated && !row.peerReceipt
        ? sessionByThread.get(row.item.childId)
        : undefined;
    const agent = session ? sessionIconAgent(session, agents) : undefined;
    const conversation =
      delegated && !row.peerReceipt
        ? inventoryByConversation.get(
            session?.conversationId ?? row.item.childId,
          )
        : undefined;
    const result = delegated && !row.peerReceipt && !runningFor && (
      <DelegateOutcome
        entry={
          row.card ??
          backgroundTaskEntryFromChildWork(row.item, {
            chatThreadId: chatKey ?? '',
            startedAt: row.startedAtMs,
          })
        }
        session={session}
        station={station}
        readsHost={readsHost}
        pullRequests={conversation?.pullRequests}
      />
    );
    return (
      <TickingChildWorkRow
        key={row.key}
        now={relativeNow}
        row={row}
        station={station}
        agent={agent}
        delegateModel={delegateModel(session)}
        branch={conversation?.observedWorkspace?.branch}
        surface={runningFor ? 'inspector' : 'agents'}
        outcome={result}
        footer={
          !runningFor &&
          readsHost &&
          session?.status === 'closed' && <DelegateBranches session={session} />
        }
        showProvenance={false}
        onOpenSession={(threadId) => showSurface('chat', { session: threadId })}
        onOpenChild={open}
      />
    );
  }
  if (runningFor) {
    // The Work inspector also owns command, monitor and tool controls.
    const spawned = new Set(
      [...view.running, ...view.finished].map(
        (row) => row.item.parent?.toolCallId,
      ),
    );
    const jobs = tools.running.filter(
      (entry) => entry.source === 'tool-event' && !spawned.has(entry.id),
    );
    const live = view.running.filter((row) => row.item.status === 'running');
    const empty = !jobs.length && !live.length;
    return (
      <div className="agent-rows" ref={ref} data-layout={layout} hidden={empty}>
        {!empty && (
          <ul
            className="background-tasks-sheet__list"
            aria-label="Running background tasks"
          >
            {jobs.map((entry) => (
              <TickingTaskRow
                key={entry.id}
                entry={entry}
                station={station}
                outcomeChip={entry.state}
                onOpenTranscript={(threadId) =>
                  showSurface('chat', { session: threadId })
                }
              />
            ))}
            {live.map(renderRow)}
          </ul>
        )}
      </div>
    );
  }
  const nothing = !view.running.length && !view.finished.length;
  const pending = !!chatKey && sessionsQuery.data === undefined;
  const showHeading = view.running.length + view.finished.length > 1;
  const older = Math.max(0, view.finished.length - 3);
  return (
    <div className="agents-pane agent-rows" ref={ref} data-layout={layout}>
      {nothing && pending && !sessionsQuery.isError && (
        <SkeletonBlock count={3} label="Loading agent work" />
      )}
      {nothing ? (
        (!chatKey || (!pending && !sessionsQuery.isError)) && (
          <Empty
            variant="compact"
            {...emptyStateFor({ hasChat: !!chatKey, subagentNotice })}
          />
        )
      ) : (
        <>
          {subagentNotice && (
            <p className="agents-pane__note">
              {subagentNotice.label} {subagentNotice.description}
            </p>
          )}
          <AgentSection
            key={`active-${chatKey}`}
            label="Active"
            rows={view.running}
            showHeading={showHeading}
          >
            {readsHost &&
              view.running.some((row) => row.stopEndsParentTurn) && (
                <p className="agents-pane__note agents-pane__linked">
                  <LinkGlyph />
                  Stopping a linked sub-agent would also stop its parent’s turn.
                </p>
              )}
            <ul
              className="agents-pane__list"
              aria-label="Active agents in this chat"
            >
              {view.running.map(renderRow)}
            </ul>
          </AgentSection>
          <AgentSection
            key={`finished-${chatKey}`}
            label="Finished"
            rows={view.finished}
            showHeading={showHeading}
          >
            <ul
              className="agents-pane__list"
              aria-label="Finished agents in this chat"
            >
              {view.finished.slice(0, expanded ? undefined : 3).map(renderRow)}
            </ul>
            {older > 0 && (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={expanded}
                onClick={() =>
                  setExpandedChat(expanded ? undefined : (chatKey ?? undefined))
                }
              >
                {expanded
                  ? 'Show fewer results'
                  : older === 1
                    ? '1 older result'
                    : `${older} older results`}
              </Button>
            )}
          </AgentSection>
        </>
      )}
      <AttachedNotice
        notice={
          chatKey && sessionsQuery.isError
            ? {
                tone: 'warning',
                text: pending
                  ? "Couldn't load agent work"
                  : 'Could not refresh agent work',
                action: {
                  label: 'Retry',
                  pending: sessionsQuery.isFetching,
                  onClick: () => void sessionsQuery.refetch(),
                },
              }
            : null
        }
      />
    </div>
  );
}
