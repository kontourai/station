import { type ReactNode, useId, useMemo, useState } from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { attentionWord } from '../../views/home/work-status';
import { BrainGlyph, PlugGlyph } from '../icons/Glyph';
import { LiveThought } from './ReasoningSection';
import { reasoningHeadline } from './reasoning-headline';
import { useStationSessionTitle } from './station-session-titles';
import { ToolCallBatchTiming } from './ToolCallBatchTiming';
import { ToolCallGlyph } from './ToolCallDisplay';
import { ToolCallElapsed } from './ToolCallElapsed';
import { classifyToolCallRun, type ToolCallGroup } from './tool-call-groups';
import {
  engineToolActivityOf,
  runningCallLabelParts,
} from './tool-call-labels';
import type { ToolCallLike, ToolCallRun } from './tool-call-runs';
import { toolDisplayView } from './tool-display-view';
import { useRunWithObservedRunningCalls } from './useObservedRunningToolCalls';
import './chat.css';
import './ToolCallBatch.css';

export interface ToolCallBatchProps<P extends ToolCallLike> {
  run: ToolCallRun<P>;
  /**
   * Renders a single call's full detail — callers pass their existing
   * per-part `ToolCallDisplay` renderer (including its `onApprove` wiring)
   * so this component never builds a second detail renderer.
   */
  renderCall: (part: P, index: number, expanded?: boolean) => ReactNode;
  /** Renders narration folded into the run (`run.interludes`) inside the
   * transcript, between the calls it originally sat between. */
  renderInterlude?: (part: P, index: number) => ReactNode;
  disclosure?: { open: boolean; toggle: () => void };
  /** The run belongs to the turn in progress: a collapsed batch shows what
   * the agent is thinking above the calls it is running. */
  live?: boolean;
}

/** The headline of the run's latest reasoning step, if it has one. */
function latestThought(group: ToolCallGroup): string | undefined {
  let latest: { index: number; content: string } | undefined;
  for (const { part, index } of group.interludes) {
    if (part.type !== 'reasoning' || typeof part.content !== 'string') continue;
    if (!latest || index > latest.index)
      latest = { index, content: part.content };
  }
  return latest ? reasoningHeadline(latest.content) : undefined;
}

/**
 * Renders a run produced by `tool-call-runs.ts#splitToolCallRuns`. This
 * component itself is lazy-loaded (see `MessageContent.tsx`/
 * `StreamingMessage.tsx`) — a solo call without reasoning stays inline, so
 * by the time this module is on the wire there is always something worth
 * collapsing.
 *
 * Classification (`classifyToolCallRun` — the verb taxonomy, target
 * extraction, batch summary) happens here, inside the lazy chunk, rather
 * than in the eager split — see `tool-call-groups.ts`'s module doc.
 */
export function ToolCallBatch<P extends ToolCallLike>({
  run: recordedRun,
  renderCall,
  renderInterlude,
  disclosure,
  live = false,
}: ToolCallBatchProps<P>) {
  const previewEnabled = useChatWorkspacePreview().enabled;
  const run = useRunWithObservedRunningCalls(recordedRun);
  const [localOpen, setLocalOpen] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);
  const isOpen = disclosure?.open ?? localOpen;
  const toggle = disclosure?.toggle ?? (() => setLocalOpen((open) => !open));
  const rowsId = useId();
  const sessionTitle = useStationSessionTitle();
  const group = useMemo(
    () => classifyToolCallRun(run, { sessionTitle }),
    [run, sessionTitle],
  );
  const thought = useMemo(() => latestThought(group), [group]);

  if (group.calls.length === 1 && group.interludes.length === 0) {
    const only = group.calls[0];
    return <>{renderCall(only.part, only.index)}</>;
  }
  // The same anatomy as a single row — kind glyph, label, chevron — so a
  // solo call that gains a sibling changes its words, not its shape.
  const kinds = new Set(group.calls.map((call) => call.kind));
  const reasoning = group.interludes.some(
    ({ part }) => part.type === 'reasoning',
  );
  const Glyph = reasoning ? BrainGlyph : PlugGlyph;

  return (
    <div className="tool-call-batch">
      <button
        type="button"
        className="tool-call-batch__summary"
        aria-expanded={isOpen}
        aria-controls={rowsId}
        onClick={toggle}
      >
        {!reasoning && kinds.size === 1 ? (
          <ToolCallGlyph
            kind={group.calls[0]!.kind}
            className="tool-call__glyph"
          />
        ) : (
          <span className="tool-call__glyph" aria-hidden="true">
            <Glyph />
          </span>
        )}
        <span className="tool-call-batch__summary-content">
          <span className="tool-call-batch__label">{group.summary}</span>
          {/* A collapsed batch must disclose failure without being opened
            (station#2652 redesign) — the summary alone would bury it. */}
          {group.failedCount > 0 && (
            <span className="tool-call-batch__failed">
              {group.failedCount === 1
                ? '1 failed'
                : `${group.failedCount} failed`}
            </span>
          )}
          {/* station#1569 (item 3): the verb alone can only decline to claim
            completion — it cannot say HOW MANY of these calls may never have
            run. Same disclosure duty as the failure count beside it. */}
          {/* A failure a later identical call recovered is history, not the
            outcome: named neutrally so it is not read as still broken. */}
          {group.recoveredCount > 0 && (
            <span className="tool-call-batch__retried">
              {`${group.recoveredCount} retried`}
            </span>
          )}
          {group.unresolvedCount > 0 && (
            <span className="tool-call-batch__unresolved">
              {group.unresolvedCount === 1
                ? '1 with no result'
                : `${group.unresolvedCount} with no result`}
            </span>
          )}
          {group.unknownOutcomeCount > 0 && (
            <span className="tool-call-batch__unresolved">
              {group.unknownOutcomeCount === 1
                ? '1 unknown outcome'
                : `${group.unknownOutcomeCount} unknown outcomes`}
            </span>
          )}
          {group.awaitingApprovalCount > 0 && (
            <span className="tool-call-batch__awaiting">
              {group.awaitingApprovalCount === 1
                ? attentionWord('approval')
                : `${group.awaitingApprovalCount} need approval`}
            </span>
          )}
          {group.deniedCount > 0 && (
            <span className="tool-call-batch__failed">
              {group.deniedCount === 1
                ? '1 denied'
                : `${group.deniedCount} denied`}
            </span>
          )}
          {group.cancelledCount > 0 && (
            <span className="tool-call-batch__unresolved">
              {group.cancelledCount === 1
                ? '1 cancelled'
                : `${group.cancelledCount} cancelled`}
            </span>
          )}
          {previewEnabled && <ToolCallBatchTiming group={group} />}
        </span>
        <span className="tool-call-batch__chevron" aria-hidden="true">
          ›
        </span>
      </button>
      {/* While the turn runs, the latest reasoning step's headline says why
          the calls below are happening; opening the batch shows every step
          in full. Once the answer follows or the turn settles it folds into
          the summary. */}
      {!isOpen && (
        <LiveThought
          text={live || group.inProgress ? thought : undefined}
          className="tool-call-batch__child tool-call-batch__thought"
        />
      )}
      {!isOpen && <LiveCallRows group={group} live={live} />}
      {!isOpen &&
        group.calls
          .filter(
            (call) =>
              call.awaitingApproval ||
              (group.awaitingApprovalCount > 0 && call.inProgress),
          )
          .map((call) => (
            <div
              key={call.part.toolCallId ?? `awaiting:${call.index}`}
              className="tool-call-batch__pending-grant"
            >
              {renderCall(call.part, call.index, true)}
            </div>
          ))}
      <div id={rowsId} className="tool-call-batch__details" hidden={!isOpen}>
        {isOpen && (
          <ToolCallBatchRows
            group={group}
            renderCall={renderCall}
            renderInterlude={renderInterlude}
            prioritizeLiveCalls={previewEnabled}
            showEarlier={showEarlier}
            toggleEarlier={() => setShowEarlier((shown) => !shown)}
          />
        )}
      </div>
    </div>
  );
}

function ToolCallBatchRows<P extends ToolCallLike>({
  group,
  renderCall,
  renderInterlude,
  prioritizeLiveCalls,
  showEarlier,
  toggleEarlier,
}: Pick<ToolCallBatchProps<P>, 'renderCall' | 'renderInterlude'> & {
  group: ToolCallGroup<P>;
  prioritizeLiveCalls: boolean;
  showEarlier: boolean;
  toggleEarlier: () => void;
}) {
  const orderedCalls = prioritizeLiveCalls
    ? group.calls.filter((call) => !call.inProgress)
    : group.calls;
  const earlier =
    prioritizeLiveCalls && group.inProgress
      ? orderedCalls
          .slice(0, Math.max(0, orderedCalls.length - MAX_LIVE_CALL_ROWS))
          .filter((call) => !call.awaitingApproval && !call.failed)
      : [];
  const hidden = showEarlier ? new Set() : new Set(earlier);
  const notes = group.interludes.map(({ part, index }) => ({
    index,
    node: (
      <div className="tool-call-batch__note" key={`note:${index}`}>
        {renderInterlude?.(part, index)}
      </div>
    ),
  }));
  const callRow = (call: ToolCallGroup<P>['calls'][number]) => {
    const { part, index, failed } = call;
    const { error, result } = toolDisplayView(part);
    const errorText =
      error ?? (typeof result === 'string' ? result : undefined);
    const excerpt = failed
      ? errorText?.trim().split('\n', 1)[0].slice(0, 240)
      : undefined;
    return (
      <div className="tool-call-batch__row" key={part.toolCallId ?? index}>
        {renderCall(part, index, true)}
        {excerpt && <p className="tool-call-batch__excerpt">{excerpt}</p>}
      </div>
    );
  };

  return (
    <>
      {earlier.length > 0 && (
        <button
          type="button"
          className="tool-call-batch__earlier"
          aria-expanded={showEarlier}
          onClick={toggleEarlier}
        >
          {`${showEarlier ? 'Hide' : 'Show'} ${earlier.length} earlier ${earlier.length === 1 ? 'call' : 'calls'}`}
        </button>
      )}
      {[
        ...orderedCalls
          .filter((call) => !hidden.has(call))
          .map((call) => ({ index: call.index, node: callRow(call) })),
        ...notes,
      ]
        .sort((a, b) => a.index - b.index)
        .map(({ node }) => node)}
      {prioritizeLiveCalls && group.activeCalls.map(callRow)}
    </>
  );
}

type LiveCall = ToolCallGroup['calls'][number];

/** Live child rows shown under a running batch's summary before overflow. */
export const MAX_LIVE_CALL_ROWS = 2;

const liveCallKey = (call: LiveCall) =>
  call.part.toolCallId ?? `call:${call.index}`;

/**
 * The calls a running batch is executing right now, each on its own row
 * under the stable summary: at most {@link MAX_LIVE_CALL_ROWS}, then
 * "+N more". At the live edge of a turn, the last call stays on its row
 * between calls (the agent is thinking about its result), so each call does
 * not close the row only for the next to open it again. Otherwise empty (and
 * collapsed to no height) once nothing runs.
 * A call awaiting a grant elsewhere in the batch already renders its running
 * siblings in full below, so they are not repeated here.
 */
function LiveCallRows({
  group,
  live: atLiveEdge,
}: {
  group: ToolCallGroup;
  live: boolean;
}) {
  const latest = group.calls.at(-1);
  const live =
    group.awaitingApprovalCount > 0
      ? []
      : group.activeCalls.length > 0 || !atLiveEdge || !latest
        ? group.activeCalls
        : [latest];
  const overflow = Math.max(0, live.length - MAX_LIVE_CALL_ROWS);
  return (
    <div className="tool-call-batch__live">
      {Array.from({ length: MAX_LIVE_CALL_ROWS }, (_, slot) => (
        // Slots are positional on purpose: a slot whose call finishes and is
        // followed by the next one crossfades in place instead of the row
        // leaving and another arriving.
        <LiveCallSlot key={slot} call={live[slot]} />
      ))}
      <OverflowSlot count={overflow} />
    </div>
  );
}

function LiveCallSlot({ call }: { call?: LiveCall }) {
  const key = call ? liveCallKey(call) : undefined;
  // What the slot shows while it closes (its last call) and the row fading
  // out beneath a successor. Adjusted during render only when the key
  // changes, the documented React pattern for state derived from props.
  const [shown, setShown] = useState<{ key?: string; call?: LiveCall }>({
    key,
    call,
  });
  const [leaving, setLeaving] = useState<
    { key: string; call: LiveCall } | undefined
  >();
  if (key !== shown.key) {
    if (key !== undefined && shown.key !== undefined && shown.call) {
      setLeaving({ key: shown.key, call: shown.call });
    } else if (key === undefined && leaving) {
      // Closing before an outgoing row's fade ended: that row is no longer
      // rendered, so its animationend never comes. Dropped now, it cannot
      // reappear as a ghost under the slot's next call.
      setLeaving(undefined);
    }
    setShown({ key, call: call ?? shown.call });
  }
  const open = call !== undefined;
  const current = call ?? shown.call;
  return (
    <div
      className="tool-call-batch__slot"
      data-open={open ? 'true' : 'false'}
      aria-hidden={open ? undefined : true}
    >
      <div className="tool-call-batch__slot-inner">
        {open && leaving && (
          <LiveCallRow
            key={`leaving:${leaving.key}`}
            call={leaving.call}
            live={false}
            className="tool-call-batch__child--leaving"
            onAnimationEnd={() => setLeaving(undefined)}
          />
        )}
        {current && (
          <LiveCallRow
            key={liveCallKey(current)}
            call={current}
            live={open}
            className={
              open && leaving ? 'tool-call-batch__child--entering' : undefined
            }
          />
        )}
      </div>
    </div>
  );
}

function LiveCallRow({
  call,
  live,
  className,
  onAnimationEnd,
}: {
  call: LiveCall;
  /** False for a retained snapshot (a closing slot, an outgoing row): it
   * neither animates nor keeps a clock running. */
  live: boolean;
  className?: string;
  onAnimationEnd?: () => void;
}) {
  const active = live && call.inProgress;
  const leaving = onAnimationEnd !== undefined;
  const progress =
    typeof call.part.progressMessage === 'string'
      ? call.part.progressMessage.trim()
      : '';
  // The pulse already says it is running, so the row spends its width on
  // what is running; the verb stays for screen readers and the tooltip.
  const parts = call.inProgress
    ? runningCallLabelParts(
        call.kind,
        toolDisplayView(call.part).args,
        call.label,
      )
    : undefined;
  return (
    <div
      className={
        className
          ? `tool-call-batch__child ${className}`
          : 'tool-call-batch__child'
      }
      data-tool-call-id={call.part.toolCallId}
      aria-hidden={leaving ? true : undefined}
      onAnimationEnd={
        onAnimationEnd
          ? (event) => {
              if (event.target === event.currentTarget) onAnimationEnd();
            }
          : undefined
      }
    >
      <ToolCallGlyph
        kind={call.kind}
        activity={engineToolActivityOf(
          toolDisplayView(call.part).toolName,
          call.part.server,
          toolDisplayView(call.part).args,
        )}
        className="tool-call__glyph"
      />
      <span
        className={
          active
            ? 'tool-call__label tool-call__label--active'
            : 'tool-call__label'
        }
        title={call.label}
      >
        {parts ? (
          <>
            <span className="sr-only">{parts.verb} </span>
            {parts.target}
          </>
        ) : (
          call.label
        )}
      </span>
      {progress && (
        <span className="tool-call-batch__child-progress">{progress}</span>
      )}
      {active && (
        <ToolCallElapsed
          startedAt={
            typeof call.part.startedAt === 'string'
              ? call.part.startedAt
              : undefined
          }
        />
      )}
    </div>
  );
}

function OverflowSlot({ count }: { count: number }) {
  // The last non-zero count stays on screen while the slot closes.
  const [lastCount, setLastCount] = useState(count);
  if (count > 0 && count !== lastCount) setLastCount(count);
  const open = count > 0;
  return (
    <div
      className="tool-call-batch__slot"
      data-open={open ? 'true' : 'false'}
      aria-hidden={open ? undefined : true}
    >
      <div className="tool-call-batch__slot-inner">
        {lastCount > 0 && (
          <div className="tool-call-batch__child tool-call-batch__child--more">
            {`+${lastCount} more`}
          </div>
        )}
      </div>
    </div>
  );
}
