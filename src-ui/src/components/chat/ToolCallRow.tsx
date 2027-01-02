import type { EngineToolActivity } from '@kontourai/station-contracts/engine-tool-phrases';
import { runtimeEventContentForDisplay } from '@kontourai/station-contracts/runtime-event-content';
import {
  parseStationControlRefusal,
  stationControlRefusalView,
} from '@kontourai/station-contracts/station-control-refusal';
import { useMemo } from 'react';
import { useRevealOnce } from '../../hooks/useRevealOnce';
import { attentionWord } from '../../views/home/work-status';
import {
  AgentGlyph,
  ArrowDownGlyph,
  ArrowRightGlyph,
  CameraGlyph,
  ChecklistGlyph,
  CodeGlyph,
  DiscardGlyph,
  DocumentGlyph,
  EditGlyph,
  GlobeGlyph,
  PauseGlyph,
  PlugGlyph,
  QuestionGlyph,
  SearchGlyph,
  SparkleGlyph,
  TerminalGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import { StationMarkGlyph } from '../icons/StationMarkGlyph';
import { LazyBoundary } from '../LazyBoundary';
import { StatusChip } from '../StatusChip';
import { Tag } from '../Tag';
import { LoadFullContent } from './LoadFullContent';
import { transcriptMcpToolRef } from './mcp-app-tool-ref';
import { useStationSessionTitle } from './station-session-titles';
import {
  ToolCallApproval,
  useRememberedApprovalToggle,
} from './ToolCallApproval';
import { isolateRightToLeft, ToolCallDetails } from './ToolCallDetails';
import type { ToolCallDisplayProps } from './ToolCallDisplay';
import { ToolCallElapsed } from './ToolCallElapsed';
import {
  callLabel,
  classifyToolCall,
  describedCommandParts,
  engineToolActivityOf,
  isToolCallActive,
  isToolCallAwaitingApproval,
  type ToolCallKind,
  toolCallOutcomes,
  toolCallOutcomeText,
  toolCallPhase,
  toolCallServerLabel,
} from './tool-call-labels';
import { toolDisplayView } from './tool-display-view';
import { useApprovalContent } from './useApprovalContent';

const loadTranscriptMCPApp = () => import('./TranscriptMCPApp');

import './StationToolGlyph.css';

const KIND_GLYPH: Record<
  ToolCallKind,
  React.ComponentType<{ className?: string }>
> = {
  read: DocumentGlyph,
  write: EditGlyph,
  delete: DiscardGlyph,
  exec: TerminalGlyph,
  search: SearchGlyph,
  station: StationMarkGlyph,
  other: PlugGlyph,
};

/** An engine built-in's own glyph, in place of the generic plug. */
const ACTIVITY_GLYPH: Record<
  EngineToolActivity,
  React.ComponentType<{ className?: string }>
> = {
  plan: ChecklistGlyph,
  'plan-mode': ChecklistGlyph,
  'web-fetch': GlobeGlyph,
  'web-search': GlobeGlyph,
  skill: SparkleGlyph,
  'tool-load': SparkleGlyph,
  subagent: AgentGlyph,
  question: QuestionGlyph,
  background: TerminalGlyph,
  input: TerminalGlyph,
  resource: DocumentGlyph,
  image: CameraGlyph,
  time: TimeGlyph,
  script: CodeGlyph,
};

/** The row's kind glyph: decorative, except Station's mark, named "Station". */
export function ToolCallGlyph({
  kind,
  activity,
  className,
}: {
  kind: ToolCallKind;
  /** An engine built-in's activity, for `other` calls. */
  activity?: EngineToolActivity;
  className?: string;
}) {
  const Glyph =
    kind === 'other' && activity ? ACTIVITY_GLYPH[activity] : KIND_GLYPH[kind];
  return kind === 'station' ? (
    <span
      className={`${className} tool-call__glyph--station`}
      role="img"
      aria-label="Station"
      title="Station"
    >
      <Glyph />
    </span>
  ) : (
    <span className={className} aria-hidden="true">
      <Glyph />
    </span>
  );
}

/**
 * One work activity as a quiet, single-line row (archive#2652 redesign):
 * a small kind glyph, a verb-first label ("Read app.tsx", "Ran npm run
 * build:ui"), and — only when something went wrong — a visible outcome flag.
 * The prose leads; the activity recedes.
 *
 * Honesty rules this row holds:
 *
 * - **A failure is visible without expanding.** `error`/`state: 'error'`
 *   renders a collapsed "Failed" flag; a denial renders its own badge
 *   ("User denied" / "Blocked by Station" — the archive#3091/#3117
 *   distinction is preserved verbatim). A reader never has to open a row to
 *   learn the call went wrong.
 * - **No expand affordance over nothing.** A call with no arguments, no
 *   result, and no error renders as static text — no chevron, no button,
 *   no tab stop — rather than a disclosure that opens an empty panel.
 * - **No raw internal state strings.** The old row printed `state` verbatim
 *   ("call", "result") as a badge — an internal enum in the UI. Outcome is
 *   now derived: running → progressive verb + pulse; failure/cancellation →
 *   a flag; success → the past-tense verb alone, with the explicit
 *   "Success" confirmation in the expanded status footer.
 */
export function ToolCallRow({
  toolCall,
  onApprove,
  showDetails = true,
  appTools,
}: ToolCallDisplayProps & { appTools: ReadonlySet<string> }) {
  // `null` until the user toggles the row: until then it follows
  // `openByDefault` below, so a pending multi-line command opens and the row
  // closes again once the request settles.
  const [userExpanded, setUserExpanded] = useRememberedApprovalToggle(toolCall);

  const id = toolCall.toolCallId || '';
  // Identity-keyed one-shot entrance (archive#2651): keyed to the tool call
  // id, never to mount, so virtualizer recycling, stream→history promotion,
  // and expand/collapse cannot replay it. A call without a stable id gets no
  // entrance rather than a replaying one.
  const revealClass = useRevealOnce(id ? `tool:${id}` : undefined);
  const server = toolCall.server;
  const candidateRef = transcriptMcpToolRef(toolCall);
  const appToolRef =
    candidateRef && appTools.has(candidateRef) ? candidateRef : undefined;
  // docs/design/event-content-spill.md: an approval whose content was
  // stored out of line is loaded whole before Allow is offered, and the
  // loaded arguments are what the details show.
  const { gate: contentGate, loader: contentLoader } = useApprovalContent(
    toolCall,
    isToolCallAwaitingApproval(toolCall) && Boolean(onApprove),
  );
  // Until then, any reference shows as its marked preview, never as a
  // reference object.
  const display = toolDisplayView(
    contentGate.args !== undefined
      ? { ...toolCall, args: contentGate.args }
      : {
          ...toolCall,
          args: runtimeEventContentForDisplay(toolCall.args),
          output: runtimeEventContentForDisplay(toolCall.output),
          result: runtimeEventContentForDisplay(toolCall.result),
          error: runtimeEventContentForDisplay(toolCall.error),
        },
  );
  const toolName = display.toolName;
  const originalName = toolCall.originalName;
  const args = display.args;
  const result = display.result;
  const error = display.error;
  // A station-control refusal: the one Station kept whole on a history
  // read (where the output is an excerpt), else the live call's own whole
  // result. Only a station-control tool's result is ever read as one.
  const refusal =
    stationControlRefusalView(toolCall.stationControlRefusal) ??
    parseStationControlRefusal(toolName, error) ??
    parseStationControlRefusal(toolName, result);
  const cancelled = toolCall.cancelled || toolCall.state === 'cancelled';
  // station#1558: a call whose SESSION ended before any result arrived. Both
  // write paths stamp the same state — `runtime-event-projection.ts` on
  // rehydration and `streamHandlers.ts` live — and the engine's own
  // explanation rides along as the result text.
  const unresolved = toolCall.state === 'unresolved';
  const approvalStatus = toolCall.approvalStatus;
  const state = toolCall.state;
  const progressMessage = toolCall.progressMessage;
  const outputTruncated = toolCall.outputTruncated === true;
  const purpose = display.purpose;

  const failed = Boolean(error) || state === 'error';
  const awaitingApproval = isToolCallAwaitingApproval(toolCall);

  const kind = classifyToolCall({
    toolName,
    toolKind: toolCall.toolKind,
    args,
    server,
  });
  const sessionTitle = useStationSessionTitle();
  const phase = toolCallPhase(toolCall);
  // The one "executing now" rule (`isToolCallActive`): verb, highlight and
  // live progress line all follow it.
  const running = isToolCallActive(toolCall);
  // The flags beside the label (Failed, Canceled, Expired, Allowed, User
  // denied, Blocked by Station and the others) come from `toolCallOutcomes`: one derivation.
  const outcomes = toolCallOutcomes({ ...toolCall, outputTruncated });
  const toolTitle = toolCall.toolTitle;
  const label = useMemo(
    () =>
      callLabel(kind, toolName, args, phase, {
        server,
        sessionTitle,
        title: toolTitle,
        result,
        refusal,
      }),
    [
      kind,
      toolName,
      args,
      phase,
      server,
      sessionTitle,
      toolTitle,
      result,
      refusal,
    ],
  );
  const describedCommand = describedCommandParts(kind, args, label);
  // The server tag needs a name that cannot be a path: Claude's `mcp__`
  // form, an ACP `Tool:` title, a reported `server`, or a call no file,
  // command or search verb describes. A bare `a/b` title on a read is a path.
  const serverLabel =
    kind === 'other' || server || /^(?:mcp__|Tool: )/u.test(toolName)
      ? toolCallServerLabel(toolName, server, toolCall.toolServerTitle)
      : undefined;
  const activity = engineToolActivityOf(toolName, server, args);

  const hasArgs =
    typeof args === 'string'
      ? args.length > 0
      : args && typeof args === 'object'
        ? Object.keys(args).length > 0
        : Boolean(args);
  // The disclosure's whole contract: it only exists when it has something to
  // show. A chevron over an empty panel is a promise nothing derives.
  const hasDetail = Boolean(hasArgs) || result !== undefined || Boolean(error);
  const allowDetails = showDetails || (awaitingApproval && Boolean(onApprove));

  // #3382: every pending call that has something to show opens its details,
  // so what is being approved is on screen next to Allow and Deny. The label
  // can hide part of it in too many ways to detect them all: a first line
  // with "(+N lines)", a cut ("…"), characters it drops, and a CSS ellipsis
  // at narrow widths. The user can still collapse it (remembered per request).
  const openByDefault = awaitingApproval && Boolean(onApprove) && hasDetail;
  const isExpanded = userExpanded ?? openByDefault;
  const toggleExpanded = () => setUserExpanded(!isExpanded);

  const lineContent = (
    <>
      <ToolCallGlyph
        kind={kind}
        activity={activity}
        className="tool-call__glyph"
      />
      {/* Another server's tool names its server first: "GitHub · Created
          pull request". */}
      {serverLabel && <Tag className="tool-call__server">{serverLabel}</Tag>}
      {/* Right-to-left words isolated, as in the details, so the label and
          the details show the same word order. */}
      <span
        className={
          running
            ? 'tool-call__label tool-call__label--active'
            : 'tool-call__label'
        }
      >
        {describedCommand ? (
          <>
            {isolateRightToLeft(describedCommand.description, 0)}
            <span className="tool-call__command">
              {' · '}
              {isolateRightToLeft(describedCommand.command, 1)}
            </span>
          </>
        ) : (
          isolateRightToLeft(label, 0)
        )}
      </span>
      {purpose && <span className="tool-call__purpose">Why: {purpose}</span>}
      {outcomes.map((outcome) => (
        <StatusChip
          key={outcome.word}
          tone={outcome.tone}
          className="tool-call__flag"
        >
          {toolCallOutcomeText(outcome)}
        </StatusChip>
      ))}
      {running && !awaitingApproval ? (
        // The same elapsed time a batch's running rows show.
        <ToolCallElapsed startedAt={toolCall.startedAt} />
      ) : null}
      {awaitingApproval && (
        <span
          className="tool-call__awaiting"
          role="img"
          aria-label={attentionWord('approval')}
          title={attentionWord('approval')}
        >
          <PauseGlyph />
        </span>
      )}
    </>
  );

  // The header approval pill brings the user here: an answerable
  // card names the request it answers.
  const answerable = awaitingApproval && Boolean(onApprove);
  return (
    <div
      className={revealClass ? `tool-call ${revealClass}` : 'tool-call'}
      data-approval-thread={
        answerable ? (toolCall.approvalThreadId ?? undefined) : undefined
      }
      data-approval-id={answerable ? toolCall.approvalId : undefined}
    >
      <div className="tool-call__row">
        {hasDetail && allowDetails ? (
          <button
            type="button"
            className="tool-call__line"
            aria-expanded={isExpanded}
            onClick={toggleExpanded}
          >
            {lineContent}
            <span className="tool-call__chevron" aria-hidden="true">
              {isExpanded ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
            </span>
          </button>
        ) : (
          <div className="tool-call__line tool-call__line--static">
            {lineContent}
          </div>
        )}
      </div>
      {/* Collapsed-visible only while genuinely running — a settled row
          repeating its last progress line would read as ongoing activity.
          The final message is retained in the expanded detail instead. */}
      {progressMessage && running && (
        <div className="tool-call__progress">{progressMessage}</div>
      )}
      {isExpanded && hasDetail && allowDetails && (
        // docs/design/event-content-spill.md: arguments or output stored out
        // of line show as previews until the person loads them. An approval
        // row loads its own content (above) and needs no button.
        <LoadFullContent
          threadId={
            contentGate.status === 'not-needed'
              ? toolCall.contentThreadId
              : undefined
          }
          value={{
            args: toolCall.args,
            output: toolCall.output ?? toolCall.result,
          }}
        >
          {(full) => (
            <ToolCallDetails
              id={id}
              server={server}
              toolName={toolName}
              originalName={originalName}
              args={full ? full.args : args}
              result={full && full.output !== undefined ? full.output : result}
              error={error}
              refusal={refusal}
              failed={failed}
              cancelled={cancelled}
              unresolved={unresolved}
              approvalStatus={approvalStatus}
              lastProgress={running ? undefined : progressMessage}
            />
          )}
        </LoadFullContent>
      )}
      {appToolRef && (
        <LazyBoundary
          key={id}
          load={loadTranscriptMCPApp}
          surface={{ id: 'tool-app', label: 'the app in this answer' }}
          pending={null}
          componentProps={{
            toolRef: appToolRef,
            toolCallId: id,
            args,
            result: toolCall.output ?? toolCall.result,
            source: toolCall.mcpAppPreview,
          }}
        />
      )}
      {contentLoader}
      {awaitingApproval && onApprove && (
        <ToolCallApproval
          toolCall={toolCall}
          onApprove={onApprove}
          contentGate={contentGate}
          summary={label}
          details={
            hasDetail ? (
              <ToolCallDetails
                id={id}
                server={server}
                toolName={toolName}
                originalName={originalName}
                args={args}
                result={result}
                error={error}
                refusal={refusal}
                failed={failed}
                cancelled={cancelled}
                unresolved={unresolved}
                approvalStatus={approvalStatus}
              />
            ) : null
          }
        />
      )}
    </div>
  );
}
