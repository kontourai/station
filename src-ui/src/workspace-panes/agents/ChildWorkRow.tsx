import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import {
  CHILD_WORK_SUMMARY_MAX_CHARS,
  type ChildWorkItem,
  childWorkCutOff,
  childWorkDisplayStatus,
  childWorkKindOf,
} from '@kontourai/station-contracts/child-work';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  useInterruptDelegatedTaskMutation,
  useOrchestrationSessionActivityQuery,
  useStopProviderTaskMutation,
} from '@kontourai/station-sdk';
import { type CSSProperties, type ReactNode, useMemo, useState } from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { ChildWorkActivity } from '../../components/chat/ChildWorkActivity';
import { ChildWorkIdentity } from '../../components/chat/ChildWorkIdentity';
import { DelegatedWorkCard } from '../../components/chat/DelegatedWorkCard';
import { useOptionalConversationConnection } from '../../components/conversation/ConversationConnectionContext';
import { ConversationStopControl } from '../../components/conversation/ConversationStopControl';
import { BrandIcon } from '../../components/icons/BrandIcon';
import {
  AgentGlyph,
  ArrowDownGlyph,
  ArrowRightGlyph,
  BrainGlyph,
  EngineGlyph,
  InfoGlyph,
  LinkGlyph,
  MessageGlyph,
  TerminalGlyph,
} from '../../components/icons/Glyph';
import { ModelIcon } from '../../components/icons/ModelIcon';
import {
  pairedStationName,
  StationRunLabel,
} from '../../components/StationRunLabel';
import { LiveStatusGlyph } from '../../components/status/LiveStatusGlyph';
import type { StationConnection } from '../../connections/station-connection';
import { useModelName } from '../../contexts/ModelNameContext';
import { useLongPress } from '../../hooks/useLongPress';
import {
  CHILD_WORK_MODEL_SOURCE_TEXT,
  childWorkKindLabel,
  childWorkResultText,
  childWorkStatusLabel,
  childWorkSummaryLabel,
  childWorkUsageClauses,
  formatChildWorkElapsed,
  latestChildTool,
} from '../../utils/child-work-display';
import { absoluteTime, relativeTime } from '../../utils/relativeTime';
import type { SessionIconAgent } from '../../utils/sessionDisplay';
import type {
  ChildWorkProvenance,
  ChildWorkRowModel,
} from './childWorkSelectors';
import './ChildWorkRow.css';

/**
 * #2459: one child — an engine subagent or a Station delegate — rendered from
 * the provider-neutral contract, whatever engine reported it.
 *
 * Every member is optional on the contract and optional here: a time, a token
 * count or a result nobody reported renders absent, never as 0. A terminal
 * reads as what was OBSERVED — "No result" and "Stop requested — not
 * confirmed" are not "Completed" and not "Stopped". A control renders only
 * from the row model's `stop`, which the selectors derive from a wired seam.
 */

function provenanceText(provenance: ChildWorkProvenance): string {
  switch (provenance.kind) {
    case 'conversation':
      return provenance.title
        ? `From “${provenance.title}”`
        : 'From a conversation';
    case 'task':
      return `From task ${provenance.taskId}`;
    case 'cli':
      return 'Recorded origin: CLI (reported)';
    case 'none':
      return 'No parent';
  }
}

function DelegateActivity({
  threadId,
  progress,
}: {
  threadId: string;
  progress?: string;
}) {
  const activity = useOrchestrationSessionActivityQuery(threadId, undefined, {
    staleTime: 0,
    refetchInterval: 2_000,
    retry: false,
    cancelWhenInactive: true,
  });
  const tool = useMemo(
    () =>
      activity.data
        ? latestChildTool(
            activity.data.events.map(({ event }) => event),
            threadId,
            activity.data.latestTool,
          )
        : undefined,
    [activity.data, threadId],
  );
  return <ChildWorkActivity tool={tool} progress={progress} />;
}

export function ChildWorkRow({
  row,
  now,
  showProvenance,
  onOpenSession,
  onOpenChild,
  agent,
  delegateModel,
  stationName,
  station,
  branch,
  compact,
  outcome,
  footer,
  inChatPanel,
}: {
  /** The chat's Station when the list is that chat's sheet (see the pane). */
  station?: StationConnection;
  row: ChildWorkRowModel;
  stationName?: string;
  agent?: SessionIconAgent;
  delegateModel?: { id: string; configured: boolean };
  branch?: string;
  compact?: boolean;
  outcome?: ReactNode;
  footer?: ReactNode;
  inChatPanel?: boolean;
  now: number;
  showProvenance: boolean;
  onOpenSession: (threadId: string) => void;
  onOpenChild?: (item: ChildWorkItem, title: string) => void;
}) {
  const modelName = useModelName();
  const target = useOptionalConversationConnection();
  const chatWorkspace = useChatWorkspacePreview().enabled;
  const owningStationName = target?.station?.binding.stationName ?? stationName;
  const [expanded, setExpanded] = useState(false);
  const { item } = row;
  const running = item.status === 'running';
  const interrupt = useInterruptDelegatedTaskMutation();
  const stopProviderTask = useStopProviderTaskMutation();
  const stopMutation =
    row.stop === 'delegate-interrupt' ? interrupt : stopProviderTask;
  // #2486 review: a child registered before its own turn/started can offer
  // no target yet, so a click can genuinely land on nothing — an engine-
  // generic race (`ProviderTaskStopResult`'s `no-active-task`, shared with
  // every `provider-task-stop` engine), not a Codex-specific one. Without
  // this the button stayed on "Stopping…" forever for a request that had
  // already resolved successfully to "there was nothing to stop".
  const noActiveTask =
    row.stop === 'provider-task-stop' &&
    stopProviderTask.data?.outcome === 'no-active-task';
  const stopRequested =
    (stopMutation.isPending || stopMutation.isSuccess) && !noActiveTask;

  const start = useMemo(
    () => compact && absoluteTime(row.startedAtMs ?? 0),
    [compact, row.startedAtMs],
  );
  const end = useMemo(
    () => compact && !running && absoluteTime(row.endedAtMs ?? 0),
    [compact, running, row.endedAtMs],
  );
  const elapsedMs =
    row.startedAtMs === undefined
      ? undefined
      : running
        ? now - row.startedAtMs
        : row.endedAtMs !== undefined
          ? row.endedAtMs - row.startedAtMs
          : undefined;
  const isDelegate = item.producer === 'station-delegate';
  const workKind = childWorkKindOf(item);
  const isAgent = workKind === 'agent';
  const agentName =
    isAgent && !isDelegate ? childWorkKindLabel(item, row.title) : undefined;
  // #3163: an engine subagent's OWN model, or the plain fact that its engine
  // did not report one. Never the parent's. A delegate is a session of its
  // own, whose model that session shows.
  // A shell command has no model to report.
  const model = isDelegate || !isAgent ? undefined : (item.model ?? null);
  const transcript = isDelegate ? undefined : item.transcript;
  const summary = childWorkResultText(item, row.title);
  const handle = item.result?.handle;
  const sessionHandle = handle?.kind === 'session' ? handle : undefined;
  const usage = childWorkUsageClauses(item.usage);
  const expandable = !running || Boolean(summary) || usage.length > 0;

  const stop = () => {
    if (row.stop === 'delegate-interrupt')
      return interrupt.mutateAsync({ taskId: item.childId });
    else if (row.stop === 'provider-task-stop')
      return stopProviderTask.mutateAsync({
        threadId: item.reporterThreadId,
        taskId: item.childId,
      });
  };
  // One "open": a delegate opens its own session, running or settled, and an
  // engine subagent its transcript (#3163). A row that can open does so on a
  // tap, like a chat in a list; one that cannot (a command, a monitor)
  // expands its details.
  // Child-task operations are outside the peer conversation protocol, as
  // for `TaskRow`: on a peer, or a Station no longer current, they wait for
  // that Station's own window.
  const unavailable =
    !!station && (station.routeKind !== 'host' || !station.isCurrent());
  const unavailableHint = (action: string) =>
    unavailable && station
      ? `Open on ${station.stationName} to ${action}`
      : undefined;
  const openable =
    (isDelegate ||
      Boolean(sessionHandle || transcript || item.controls?.steer)) &&
    !unavailable;
  const open = () => {
    if (onOpenChild) onOpenChild(item, row.title);
    else onOpenSession(sessionHandle?.threadId ?? item.childId);
  };
  const timingGesture = useLongPress({
    onLongPress: (button) => {
      button.focus({ preventScroll: true });
      setExpanded(true);
    },
    onClick: open,
  });
  const stopControl = row.stop && (
    <ConversationStopControl
      intent={isDelegate ? { kind: 'task', name: row.title } : { kind: 'turn' }}
      iconLabel={
        unavailableHint('stop this work') ??
        (row.stopEndsParentTurn
          ? `Stop ${row.title} and the turn that started it`
          : `Stop ${row.title}`)
      }
      onCancel={stop}
      stopPending={stopRequested}
      disabled={unavailable}
    />
  );
  const stopAction = stopControl && (
    <span className="child-work-row__stop">{stopControl}</span>
  );
  const machine =
    row.peerReceipt || row.remote?.kind === 'peer'
      ? pairedStationName(row.remote?.name)
      : row.remote?.kind === 'ssh'
        ? row.remote.name || 'Another Station'
        : undefined;
  const peerStopHint =
    row.peerReceipt && !row.stop && !unavailable
      ? 'Can’t stop here'
      : undefined;
  // The activity query reads this host. A peer receipt or a foreign chat
  // cannot identify a local session, even if the thread IDs happen to match.
  const delegateActivity =
    running &&
    isDelegate &&
    (row.peerReceipt || unavailable ? (
      <>
        {peerStopHint && !compact && (
          <span className="child-work-row__meta">{peerStopHint}</span>
        )}
        <ChildWorkActivity progress={item.progress} />
      </>
    ) : (
      <DelegateActivity threadId={item.childId} progress={item.progress} />
    ));
  const stopHint = noActiveTask && (
    <span className="child-work-row__hint" role="status">
      Nothing to stop yet — try again.
    </span>
  );
  if (chatWorkspace && inChatPanel) {
    return (
      <li>
        <DelegatedWorkCard
          item={item}
          provider={row.provider}
          stationName={machine ?? owningStationName}
          title={row.title}
          agent={agent}
          runningActivity={delegateActivity || undefined}
          observedElapsedMs={elapsedMs}
          onOpen={open}
          openUnavailable={!openable}
          actions={stopAction}
        />
        {stopHint}
      </li>
    );
  }
  // A finished delegate whose reply stopped at the output limit keeps its own
  // styling hook: it is not a finished child.
  const status = childWorkCutOff(item)
    ? 'cut-off'
    : childWorkDisplayStatus(item);
  if (compact) {
    const engineId = parseEngineId(row.provider);
    const engine = engineId
      ? (engineDisplayLabel(engineId) ?? 'Custom engine')
      : undefined;
    const kind = row.peerReceipt
      ? 'Delegated task'
      : isDelegate
        ? 'Delegated chat'
        : 'Sub-agent';
    const state = row.attention ?? childWorkStatusLabel(item);
    const modelId = isDelegate ? delegateModel?.id : model?.id;
    const label = modelId && modelName(modelId);
    const modelLabel = delegateModel?.configured
      ? `Configured · ${label}`
      : label;
    const delegateName = agent?.name !== engine && agent?.name;
    const noStop = running && !row.stop && !unavailable;
    const timing = [
      start && `Started ${start}`,
      end && `Ended ${end}`,
      end &&
        start &&
        elapsedMs !== undefined &&
        elapsedMs >= 0 &&
        `Ran for ${formatChildWorkElapsed(elapsedMs)}`,
    ]
      .filter(Boolean)
      .join(' · ');
    const time =
      end && row.endedAtMs !== undefined
        ? `Ended ${relativeTime(row.endedAtMs, now, 'explicit')}`
        : running && start && elapsedMs !== undefined && elapsedMs >= 0
          ? formatChildWorkElapsed(elapsedMs)
          : undefined;
    const detail = [delegateName, engine, agentName, modelLabel, branch]
      .filter(Boolean)
      .join(' · ');
    return (
      <li
        className="agent-line"
        data-nested={row.level > 0}
        data-status={status}
        data-waiting={!!row.attention}
        style={
          row.level
            ? ({ '--agent-depth': Math.min(row.level, 4) } as CSSProperties)
            : undefined
        }
      >
        <button
          className="agent-line__open"
          aria-description={timing || undefined}
          type="button"
          disabled={!openable}
          title={
            unavailableHint('view this work') ??
            [row.title, kind, state, detail, timing].filter(Boolean).join(' · ')
          }
          {...(timing ? timingGesture : { onClick: open })}
          onBlur={() => setExpanded(false)}
        >
          {openable && (
            <>
              <span className="sr-only">Open</span>{' '}
            </>
          )}
          <span
            className="agent-line__glyph"
            data-delegated={isDelegate}
            aria-hidden="true"
          >
            {isDelegate ? <MessageGlyph /> : <AgentGlyph />}
          </span>
          <span className="agent-line__body">
            <span className="agent-line__heading">
              <strong>{row.title}</strong>{' '}
              <span className="agent-line__timing">
                {status === 'running' && !row.attention && (
                  <LiveStatusGlyph kind="working" animate={false} />
                )}
                {time && <span className="agent-line__elapsed">{time}</span>}
              </span>
            </span>{' '}
            <span className="agent-line__meta">
              <span className="agent-line__state">
                {status === 'failed' && (
                  <LiveStatusGlyph kind="failed" animate={false} />
                )}
                {state}
              </span>
              <span className="agent-line__kind">{kind}</span>
              {noStop &&
                (row.stopEndsParentTurn ? (
                  <span className="agent-line__linked">
                    <LinkGlyph />
                    Linked
                  </span>
                ) : (
                  <span>{peerStopHint ?? 'No separate Stop'}</span>
                ))}
              {delegateName && (
                <span className="agent-line__name">{delegateName}</span>
              )}
              {(engine || agentName || modelLabel || branch || machine) && (
                <span className="agent-line__route">
                  {engine && (
                    <span className="agent-line__engine">
                      <BrandIcon
                        engineId={engineId}
                        name={engine}
                        size={16}
                        fallback={<EngineGlyph />}
                      />
                      {engine}
                    </span>
                  )}
                  {agentName && (
                    <span className="agent-line__name">{agentName}</span>
                  )}
                  {modelId && modelLabel && (
                    <span className="agent-line__model">
                      <ModelIcon
                        adjacentEngineId={engineId}
                        model={{ id: modelId, name: modelLabel }}
                        size={16}
                        fallback={<BrainGlyph />}
                      />
                      {modelLabel}
                    </span>
                  )}
                  {branch && <span className="agent-line__name">{branch}</span>}
                  {machine && <StationRunLabel label={machine} />}
                </span>
              )}
            </span>{' '}
            {expanded && timing && (
              <span className="agent-line__details">{timing}</span>
            )}
            {outcome}
            {!isDelegate && summary && (
              <span className="agents-pane__result">{summary}</span>
            )}
            {unavailable && (
              <span>
                {unavailableHint(
                  running && row.stop ? 'stop this work' : 'view this work',
                )}
              </span>
            )}
            {!openable && !unavailable && <span>Transcript unavailable</span>}
          </span>
          {!stopControl && (
            <span className="agent-line__action">
              {openable && <ArrowRightGlyph />}
            </span>
          )}
        </button>
        {stopControl}
        {stopHint}
        {footer}
      </li>
    );
  }
  const kind = isAgent
    ? (agentName ?? 'Subagent')
    : workKind === 'monitor'
      ? 'Background monitor'
      : 'Background command';
  const identity = isDelegate
    ? undefined
    : [
        kind,
        model === null ? 'Model not reported' : model && modelName(model.id),
      ]
        .filter(Boolean)
        .join(' · ');

  return (
    <li
      className="child-work-row"
      data-status={status}
      style={
        row.level > 0
          ? ({ '--child-work-level': row.level } as CSSProperties)
          : undefined
      }
    >
      <button
        type="button"
        className="child-work-row__main"
        aria-expanded={!openable && expandable ? expanded : undefined}
        title={unavailableHint('view this work')}
        disabled={!openable && !expandable}
        onClick={() =>
          openable ? open() : expandable && setExpanded((current) => !current)
        }
      >
        {/* The name is what the row shows, led by its verb: a name that stops
            at the title leaves out words on screen (Label in Name). */}
        {openable && (
          <>
            <span className="sr-only">Open</span>{' '}
          </>
        )}
        <span className="child-work-row__glyph">
          {/* A shell command is not an agent: it borrows no engine's mark. */}
          {isAgent ? (
            <ChildWorkIdentity provider={row.provider} agent={agent} />
          ) : (
            <TerminalGlyph />
          )}
        </span>
        <span className="child-work-row__text">
          <strong className="child-work-row__title">{row.title}</strong>
          {identity && (
            <span
              className="child-work-row__meta"
              title={
                model ? CHILD_WORK_MODEL_SOURCE_TEXT[model.source] : undefined
              }
            >
              {identity}
            </span>
          )}
          {machine && <StationRunLabel label={machine} />}
          {running && isDelegate ? (
            delegateActivity
          ) : running ? (
            <ChildWorkActivity
              tool={item.latestTool}
              progress={item.progress}
            />
          ) : summary || usage.length > 0 ? (
            <span className="child-work-row__summary-preview">
              {summary ?? usage.join(' · ')}
            </span>
          ) : null}
          {showProvenance && (
            <span className="child-work-row__provenance">
              {provenanceText(row.provenance)}
              {owningStationName ? ` · Via ${owningStationName}` : ''}
            </span>
          )}
        </span>
        <span className="child-work-row__status" data-status={status}>
          {/* Finished, but the reply stopped short: a neutral mark beside the word. */}
          {status === 'cut-off' ? (
            <span className="child-work-row__status-label">
              <InfoGlyph />
              {childWorkStatusLabel(item)}
            </span>
          ) : (
            childWorkStatusLabel(item)
          )}
          {elapsedMs !== undefined && (
            <small>{formatChildWorkElapsed(elapsedMs)}</small>
          )}
        </span>
        {(openable || expandable) && (
          <span className="child-work-row__chevron" aria-hidden="true">
            {expanded && !openable ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
          </span>
        )}
      </button>
      {stopAction}
      {stopHint}
      {expanded && !openable && (
        <div className="child-work-row__detail">
          {summary && (
            <p className="child-work-row__summary">
              <strong>
                {isAgent
                  ? childWorkSummaryLabel(item.result?.source)
                  : 'Result'}
              </strong>
              {' · '}
              <span>{summary}</span>
            </p>
          )}
          {!running && item.result?.source !== 'tool-return' && (
            <p className="child-work-row__note">
              No returned result was reported.
            </p>
          )}
          {summary && item.result?.summaryTruncated && (
            <p className="child-work-row__note">
              Summary cut at {CHILD_WORK_SUMMARY_MAX_CHARS.toLocaleString()}{' '}
              characters.
            </p>
          )}
          {usage.length > 0 && (
            <p className="child-work-row__usage">{usage.join(' · ')}</p>
          )}
        </div>
      )}
    </li>
  );
}
