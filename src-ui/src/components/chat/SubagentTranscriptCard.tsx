import {
  type ChildWorkDisplayStatus,
  childWorkCutOff,
  childWorkDisplayStatus,
  childWorkKindOf,
} from '@kontourai/station-contracts/child-work';
import { useId, useState } from 'react';
import {
  CHILD_WORK_GROUP_CUT_OFF_LABEL,
  CHILD_WORK_GROUP_STATUS_LABEL,
  childWorkGroupLabel,
} from '../../utils/child-work-display';
import { ArrowDownGlyph, ArrowRightGlyph, TerminalGlyph } from '../icons/Glyph';
import { ChildWorkIdentity } from './ChildWorkIdentity';
import { DelegatedWorkCard } from './DelegatedWorkCard';
import type { ToolCallLike } from './tool-call-runs';
import {
  type TranscriptChild,
  useTranscriptChildrenForCalls,
} from './transcript-child-work';

export { subagentSummaryPreview } from './DelegatedWorkCard';

/** The shell command a spawning tool call ran, when it carried one. */
function commandOf(part: ToolCallLike | undefined): string | undefined {
  const input = part?.input ?? part?.args;
  const command =
    input && typeof input === 'object' ? input.command : undefined;
  return typeof command === 'string' && command.trim()
    ? command.trim()
    : undefined;
}

export function SubagentTranscriptCard({
  child,
  call,
}: {
  child: TranscriptChild;
  call?: ToolCallLike;
}) {
  return (
    <DelegatedWorkCard
      item={child.item}
      provider={child.provider}
      stationName={child.stationName}
      command={commandOf(call)}
    />
  );
}

/** Reconstruct original runs even when the phone folds their tool work together. */
export function SubagentCardsForCalls({
  calls,
}: {
  calls: readonly { part: ToolCallLike; index: number }[];
}) {
  const runs: (typeof calls)[number][][] = [];
  for (const call of calls) {
    const run = runs.at(-1);
    if (run && run.at(-1)!.index + 1 === call.index) run.push(call);
    else runs.push([call]);
  }
  return runs.map((run) => (
    <SubagentCallGroup
      key={run[0].part.toolCallId ?? run[0].index}
      calls={run}
    />
  ));
}

function SubagentCallGroup({
  calls,
}: {
  calls: readonly { part: ToolCallLike }[];
}) {
  const children = useTranscriptChildrenForCalls(
    calls.flatMap(({ part }) => (part.toolCallId ? [part.toolCallId] : [])),
  );
  const callFor = (child: TranscriptChild) =>
    calls.find(({ part }) => part.toolCallId === child.item.parent?.toolCallId)
      ?.part;
  const [expanded, setExpanded] = useState(false);
  const groupId = useId();
  const grouped = children.length > 1;
  if (!children.length) return null;
  const counts = new Map<ChildWorkDisplayStatus | 'cut-off', number>();
  for (const child of children) {
    const status = childWorkCutOff(child.item)
      ? 'cut-off'
      : childWorkDisplayStatus(child.item);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }

  return (
    <div
      className="subagent-group"
      data-grouped={grouped}
      data-finished={
        children.every(
          (child) =>
            childWorkDisplayStatus(child.item) === 'completed' &&
            !childWorkCutOff(child.item),
        ) || undefined
      }
    >
      {grouped && (
        <button
          type="button"
          className="subagent-group__heading"
          aria-expanded={expanded}
          aria-controls={groupId}
          onClick={() => setExpanded((current) => !current)}
        >
          <span className="subagent-group__avatars" aria-hidden="true">
            {children.slice(0, 3).map((child) =>
              childWorkKindOf(child.item) === 'agent' ? (
                <ChildWorkIdentity
                  key={child.item.childId}
                  provider={child.provider}
                />
              ) : (
                <span
                  key={child.item.childId}
                  className="subagent-card__command-glyph"
                >
                  <TerminalGlyph />
                </span>
              ),
            )}
            {children.length > 3 && (
              <span className="subagent-group__more">
                +{children.length - 3}
              </span>
            )}
          </span>
          <strong>
            {childWorkGroupLabel(children.map((child) => child.item))}
          </strong>
          <span className="subagent-group__counts" aria-live="polite">
            {[...counts]
              .map(
                ([status, count]) =>
                  `${count} ${status === 'cut-off' ? CHILD_WORK_GROUP_CUT_OFF_LABEL : CHILD_WORK_GROUP_STATUS_LABEL[status]}`,
              )
              .join(' · ')}
          </span>
          {expanded ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
        </button>
      )}
      <div
        className="subagent-group__children"
        id={groupId}
        hidden={grouped && !expanded}
        onFocusCapture={() => setExpanded(true)}
        onClickCapture={() => setExpanded(true)}
      >
        {children.map((child) => (
          <SubagentTranscriptCard
            key={child.item.childId}
            child={child}
            call={callFor(child)}
          />
        ))}
      </div>
    </div>
  );
}
