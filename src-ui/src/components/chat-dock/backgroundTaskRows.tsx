import type { StationConnection } from '../../connections/station-connection';
import { StationRunLabel } from '../StationRunLabel';
// #2050: the row every background-task list renders, lifted out of
// `BackgroundTasksSheet.tsx` so the sheet and the Agents pane show ONE row
// rather than two that drift. The class names and the stylesheet stay the
// sheet's — the row is the same row, and renaming its styling would have been
// the only change a reader could see.

import type {
  ChildWorkDisplayStatus,
  ChildWorkItem,
} from '@kontourai/station-contracts/child-work';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  useInterruptDelegatedTaskMutation,
  useOrchestrationSessionActivityQuery,
  useOrchestrationSessionQuery,
  useStopProviderTaskMutation,
} from '@kontourai/station-sdk';
import {
  cacheInclusiveTotalTokens,
  foldUsageEvents,
} from '@kontourai/station-shared/usage-fold';
import { type SemanticTone } from '@kontourai/ui/react';
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import type {
  BackgroundTaskEntry,
  BackgroundTaskState,
} from '../../contexts/background-tasks-store';
import {
  CHILD_WORK_STATUS_LABEL,
  latestChildTool,
} from '../../utils/child-work-display';
import { formatDateTime } from '../../utils/relativeTime';
import {
  type SessionIconAgent,
  sessionIconAgent,
} from '../../utils/sessionDisplay';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { BackgroundTaskActivity } from '../chat/BackgroundTaskActivity';
import { ChildWorkIdentity } from '../chat/ChildWorkIdentity';
import { DelegatedWorkCard } from '../chat/DelegatedWorkCard';
import {
  AgentGlyph,
  ArrowDownGlyph,
  ArrowRightGlyph,
  TerminalGlyph,
} from '../icons/Glyph';
import './BackgroundTasksSheet.css';
import { StatusChip } from '../StatusChip';

export { backgroundTaskElapsedMs } from '../chat/BackgroundTaskActivity';

const OUTCOME_LABEL: Partial<Record<BackgroundTaskState, string>> = {
  running: WORK_STATUS_WORDS.working,
  completed: WORK_STATUS_WORDS.idle,
  stopped: WORK_STATUS_WORDS.canceled,
  // station#1558: not "Stopped" and not "Failed" — the session ended before
  // any result arrived, and whether the tool ran is unknown.
  unresolved: 'No result',
  // #2459: never "Stopped" — nothing confirmed the stop took effect.
  'stopped-unconfirmed': 'Stop requested — not confirmed',
  interrupted: CHILD_WORK_STATUS_LABEL.interrupted,
  failed: WORK_STATUS_WORDS.failed,
};

/**
 * A card's status words. A settled tool call is Idle. An agent card's "completed" is only its turn ending,
 * which says nothing about whether the work succeeded: it reads like a
 * child-work row ("Run finished"), so one word keeps one meaning in a list
 * that shows both.
 */
function outcomeLabel(
  kind: BackgroundTaskEntry['kind'],
  state: BackgroundTaskState,
  cutOff = false,
): string {
  // A delegate whose latest reply stopped at the output limit is over, but
  // not whole: it reads as the chat's own status does.
  if (kind === 'agent' && state === 'completed' && cutOff)
    return WORK_STATUS_WORDS.cutOff;
  if (kind === 'agent' && state === 'completed')
    return CHILD_WORK_STATUS_LABEL.completed;
  return OUTCOME_LABEL[state] ?? state;
}

/** Every status a background-task card or a child-work row can show. */
export type WorkStatus =
  | BackgroundTaskState
  | ChildWorkDisplayStatus
  | 'cut-off'
  | 'needs-you';

/**
 * One tone per status, regardless of row. An unconfirmed stop and a missing result are neutral: neither is
 * an outcome anyone observed. So are a cut-off reply and an
 * interrupted child: the agent that started them goes on, and a child that asks the person says 'needs-you'.
 */
const WORK_STATUS_TONE: Record<WorkStatus, SemanticTone> = {
  running: 'active',
  completed: 'neutral',
  failed: 'negative',
  interrupted: 'neutral',
  'cut-off': 'neutral',
  'needs-you': 'caution',
  stopped: 'neutral',
  cancelled: 'neutral',
  unresolved: 'neutral',
  'stopped-unconfirmed': 'neutral',
};

/**
 * The status pill the background-tasks sheet, `TaskRow` and the Agents
 * pane's `ChildWorkRow` share: one shape, sentence case, one tone per status.
 */
export function WorkStatusPill({
  status,
  label,
}: {
  status: WorkStatus;
  label: string;
}) {
  return (
    <StatusChip
      tone={WORK_STATUS_TONE[status] ?? 'neutral'}
      workStatus={label}
      className={`work-status work-status--${status}`}
    >
      {label}
    </StatusChip>
  );
}

function TaskGlyph({ kind }: { kind: BackgroundTaskEntry['kind'] }) {
  return kind === 'tool' ? <TerminalGlyph /> : <AgentGlyph />;
}

const TURN_ENDS: ReadonlySet<string> = new Set([
  'turn.completed',
  'turn.aborted',
  'runtime.error',
  'session.exited',
]);

export function TaskRow({
  entry,
  chatPanelChild,
  elapsedMs,
  outcomeChip,
  attention,
  agentName,
  renderOutcome,
  footer,
  onOpenTranscript,
  onOpen,
  agent,
  agents,
  provider,
  station,
}: {
  entry: BackgroundTaskEntry;
  chatPanelChild?: ChildWorkItem;
  /**
   * The row's work has a chat of its own: a tap opens it, as a
   * `ChildWorkRow` does, rather than expanding the row's details.
   */
  onOpen?: () => void;
  station?: StationConnection;
  agent?: SessionIconAgent;
  agents?: readonly SessionIconAgent[];
  provider?: string;
  /** Absent when no start was reported: the meta line then shows no time. */
  elapsedMs: number | undefined;
  outcomeChip?: BackgroundTaskState;
  /** What the work waits on a person for; shown in place of its status. */
  attention?: string;
  /** Names the agent on the activity line, beside its mark. */
  agentName?: string;
  /** What the work brought back, given the latest turn this row reads. */
  renderOutcome?: (
    events: readonly CanonicalRuntimeEvent[] | undefined,
  ) => ReactNode;
  /** Under the row, where it can hold a control of its own. */
  footer?: ReactNode;
  onOpenTranscript: (threadId: string, title?: string) => void;
}) {
  const chatWorkspace = useChatWorkspacePreview().enabled;
  const [expanded, setExpanded] = useState(false);
  const rowId = useId();
  const readTarget = station;
  const delegateThreadId = entry.delegateThreadId ?? '';
  const isRunningDelegate =
    entry.state === 'running' &&
    entry.stop?.kind === 'delegate-interrupt' &&
    delegateThreadId.length > 0;
  // A native child's reporter supplies engine identity, never its tools or usage.
  const identityThreadId = delegateThreadId || entry.sessionThreadId || '';
  const activity = useOrchestrationSessionActivityQuery(
    identityThreadId,
    station?.targetApiBase,
    {
      ...(readTarget ? { readTarget } : {}),
      enabled: identityThreadId.length > 0,
      staleTime: entry.state === 'running' ? 0 : 30_000,
      refetchInterval:
        delegateThreadId && entry.state === 'running' ? 2_000 : undefined,
      retry: false,
      cancelWhenInactive: true,
    },
  );
  const detail = useOrchestrationSessionQuery(delegateThreadId, {
    ...(readTarget ? { readTarget } : {}),
    enabled: expanded && delegateThreadId.length > 0,
    staleTime: entry.state === 'running' ? 0 : 30_000,
    refetchInterval: expanded && entry.state === 'running' ? 2_000 : undefined,
    retry: false,
    cancelWhenInactive: true,
  });
  const usage = useMemo(
    () =>
      delegateThreadId && detail.data
        ? foldUsageEvents(detail.data.events)
        : null,
    [detail.data, delegateThreadId],
  );
  /**
   * station#4196: "N tokens" must not present a cache-exclusive sum as the
   * task's tokens. When the provider's declared cache-inclusivity backs it
   * ('disjoint' — Claude), the figure includes cache read/write; otherwise
   * it stays the provider's own reported total, unsummed (Codex's
   * inclusivity is 'unverified', so adding its cachedInputTokens could
   * double-count).
   */
  const usageTokens = usage
    ? (cacheInclusiveTotalTokens(usage.provider, usage) ?? usage.totalTokens)
    : undefined;
  const events = useMemo(
    () => activity.data?.events.map(({ event }) => event),
    [activity.data],
  );
  // The last poll can predate the end, and a settled row stops polling. Judged
  // from what was read, not from seeing the change: a row that settles moves to
  // another group, so it mounts afresh.
  const missesEnd =
    entry.state !== 'running' &&
    delegateThreadId.length > 0 &&
    events !== undefined &&
    !events.some(({ method }) => TURN_ENDS.has(method));
  const { refetch: refetchActivity } = activity;
  const readEnd = useRef(false);
  useEffect(() => {
    if (!missesEnd || readEnd.current) return;
    readEnd.current = true;
    void refetchActivity();
  }, [missesEnd, refetchActivity]);
  const latestTool = useMemo(
    () =>
      entry.state === 'running' && delegateThreadId && events
        ? latestChildTool(events, delegateThreadId, activity.data?.latestTool)
        : undefined,
    [activity.data, events, delegateThreadId, entry.state],
  );
  const interrupt = useInterruptDelegatedTaskMutation();
  const stopRequested = interrupt.isPending || interrupt.isSuccess;
  /**
   * station#1877: a provider subagent has no delegate thread, so it gets its
   * own task-scoped control rather than borrowing the delegate one. The
   * engine emits a `task_notification` with status `stopped`, so the card
   * settles through the ordinary path and nothing is assumed here.
   */
  const stopProviderTask = useStopProviderTaskMutation();
  const providerSessionThreadId = entry.sessionThreadId ?? '';
  const isRunningProviderTask =
    entry.state === 'running' &&
    entry.stop?.kind === 'provider-task-stop' &&
    providerSessionThreadId.length > 0;
  // Child-task operations are outside the peer conversation protocol.
  const remote = !!station && station.routeKind !== 'host';
  const unavailable = remote || station?.isCurrent() === false;
  const providerStopRequested =
    stopProviderTask.isPending || stopProviderTask.isSuccess;
  // Where the work cannot be reached from here, the row explains instead.
  const opens = Boolean(onOpen) && !unavailable;

  const childProvider = provider ?? activity.data?.session?.provider;
  const childAgent =
    agent ??
    (delegateThreadId && activity.data?.session && agents
      ? sessionIconAgent(activity.data.session, agents)
      : undefined);
  const stopDelegate = isRunningDelegate && (
    <button
      type="button"
      className="background-tasks-sheet__action background-tasks-sheet__action--stop"
      disabled={stopRequested || unavailable}
      title={
        unavailable && station
          ? `Open on ${station.stationName} to stop this work`
          : undefined
      }
      onClick={() => interrupt.mutate({ taskId: delegateThreadId })}
    >
      {stopRequested ? 'Stopping…' : 'Stop'}
    </button>
  );
  const stopProvider = isRunningProviderTask && (
    <button
      type="button"
      className="background-tasks-sheet__action background-tasks-sheet__action--stop"
      disabled={providerStopRequested || unavailable}
      title={
        unavailable && station
          ? `Open on ${station.stationName} to stop this work`
          : undefined
      }
      onClick={() =>
        stopProviderTask.mutate({
          threadId: providerSessionThreadId,
          taskId: entry.id,
        })
      }
    >
      {providerStopRequested ? 'Stopping…' : 'Stop'}
    </button>
  );
  const delegateStopError = interrupt.isError && (
    <span className="background-tasks-sheet__error" role="alert">
      Could not stop this task. Try again.
    </span>
  );
  const providerStopError = stopProviderTask.isError && (
    <span className="background-tasks-sheet__error" role="alert">
      Could not stop this subagent. Try again.
    </span>
  );

  if (chatWorkspace && chatPanelChild && opens) {
    return (
      <li>
        <DelegatedWorkCard
          item={chatPanelChild}
          title={entry.title}
          provider={childProvider}
          agent={childAgent}
          stationName={station?.stationName}
          observedElapsedMs={elapsedMs}
          runningActivity={
            <BackgroundTaskActivity
              entry={entry}
              latestTool={latestTool}
              elapsedMs={undefined}
              kindShown
            />
          }
          onOpen={onOpen}
          actions={stopDelegate || stopProvider}
        />
        {delegateStopError}
        {providerStopError}
      </li>
    );
  }

  return (
    <li className="background-tasks-sheet__row">
      <button
        type="button"
        className="background-tasks-sheet__row-main"
        // A row with a chat opens it. Every other row expands: the collapsed
        // row clips its title to one line and carries no times, so its full
        // title, status and timing are worth a look even for a tool with no
        // progress text or transcript.
        aria-expanded={opens ? undefined : expanded}
        aria-label={opens ? `Open ${entry.title}` : undefined}
        // The name replaces the row's text, so the rest is its description.
        aria-describedby={
          opens && renderOutcome
            ? `${rowId}-status ${rowId}-details`
            : undefined
        }
        onClick={() =>
          opens ? onOpen?.() : setExpanded((current) => !current)
        }
      >
        <span className="background-tasks-sheet__glyph">
          {entry.kind === 'agent' ? (
            <ChildWorkIdentity provider={childProvider} agent={childAgent} />
          ) : (
            <TaskGlyph kind={entry.kind} />
          )}
        </span>
        <span className="background-tasks-sheet__row-text">
          <strong className="background-tasks-sheet__title">
            {entry.title}
          </strong>
          {station && (
            <StationRunLabel
              className="background-tasks-sheet__meta"
              label={station.stationName}
            />
          )}
          <span
            className="background-tasks-sheet__row-facts"
            id={`${rowId}-details`}
          >
            <BackgroundTaskActivity
              entry={entry}
              latestTool={latestTool}
              elapsedMs={elapsedMs}
              agentName={agentName}
            />
            {renderOutcome?.(events)}
          </span>
        </span>
        <span className="background-tasks-sheet__status" id={`${rowId}-status`}>
          {attention ? (
            <WorkStatusPill status="needs-you" label={attention} />
          ) : (
            outcomeChip && (
              <WorkStatusPill
                status={
                  outcomeChip === 'completed' && entry.cutOff === true
                    ? 'cut-off'
                    : outcomeChip
                }
                label={outcomeLabel(
                  entry.kind,
                  outcomeChip,
                  entry.cutOff === true,
                )}
              />
            )
          )}
        </span>
        <span className="background-tasks-sheet__chevron" aria-hidden="true">
          {expanded && !opens ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
        </span>
      </button>
      {footer}
      {expanded && !opens && (
        <div className="background-tasks-sheet__detail">
          <dl className="background-tasks-sheet__facts">
            <dt>Task</dt>
            <dd>{entry.title}</dd>
            {entry.delegationTitle && entry.delegationTitle !== entry.title && (
              <>
                <dt>Delegation</dt>
                <dd>{entry.delegationTitle}</dd>
              </>
            )}
            {entry.toolName && entry.toolName !== entry.title && (
              <>
                <dt>Tool</dt>
                <dd>{entry.toolName}</dd>
              </>
            )}
            {entry.toolInput && (
              <>
                <dt>Input</dt>
                <dd>{entry.toolInput}</dd>
              </>
            )}
            {/* A settled row already shows its outcome as a chip. */}
            {!outcomeChip && (
              <>
                <dt>Status</dt>
                <dd>
                  {outcomeLabel(entry.kind, entry.state, entry.cutOff === true)}
                </dd>
              </>
            )}
            {(entry.latestTool ?? latestTool) && (
              <>
                <dt>Latest tool</dt>
                <dd>{entry.latestTool ?? latestTool}</dd>
              </>
            )}
            {entry.startedAt !== undefined && (
              <>
                <dt>Started</dt>
                <dd>{formatDateTime(entry.startedAt)}</dd>
              </>
            )}
            {entry.endedAt !== undefined && entry.state !== 'running' && (
              <>
                <dt>Ended</dt>
                <dd>{formatDateTime(entry.endedAt)}</dd>
              </>
            )}
          </dl>
          {entry.detail && (
            <p className="background-tasks-sheet__detail-text">
              {entry.detail}
            </p>
          )}
          {usage && (
            <span className="background-tasks-sheet__usage">
              {/* An engine that reported no token count (ACP reports context
                  occupancy only) drops the token clause rather than printing
                  a `0 tokens` nobody measured — station#3201. Tool uses are
                  counted by Station from `tool.completed`, so zero there is
                  a real zero and always prints. */}
              {usageTokens !== undefined &&
                `${usageTokens.toLocaleString()} tokens · `}
              {usage.toolCalls} tool {usage.toolCalls === 1 ? 'use' : 'uses'}
            </span>
          )}
        </div>
      )}
      {delegateThreadId && (!opens || isRunningDelegate) && (
        <div className="background-tasks-sheet__task-footer">
          <span className="background-tasks-sheet__task-actions">
            {!opens && (
              <button
                type="button"
                className="background-tasks-sheet__action"
                disabled={unavailable}
                title={
                  unavailable && station
                    ? `Open on ${station.stationName} to view this transcript`
                    : undefined
                }
                onClick={() => onOpenTranscript(delegateThreadId, entry.title)}
              >
                Open chat
              </button>
            )}
            {stopDelegate}
          </span>
          {delegateStopError}
        </div>
      )}
      {isRunningProviderTask && (
        <div className="background-tasks-sheet__task-footer">
          <span className="background-tasks-sheet__task-actions">
            {stopProvider}
          </span>
          {providerStopError}
        </div>
      )}
    </li>
  );
}
