import type { McpAppPreviewReference } from '@kontourai/station-contracts/board';
import type { EngineToolActivity } from '@kontourai/station-contracts/engine-tool-phrases';
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import { parseMcpToolRef } from '@kontourai/station-contracts/layout';
import { runtimeEventContentForDisplay } from '@kontourai/station-contracts/runtime-event-content';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  parseStationControlRefusal,
  type StationControlRefusalView,
  stationControlRefusalView,
} from '@kontourai/station-contracts/station-control-refusal';
import {
  hasHiddenCharacters,
  revealHiddenCharacters,
} from '@kontourai/station-shared/display-reveal';
import {
  CLAUDE_WORKSPACE_RULES_TOOL,
  type ToolRequestRuleGrant,
  type ToolRequestServerGrant,
  type ToolRequestSessionGrant,
} from '@kontourai/station-shared/tool-request-preview';
import { memo, useMemo, useState } from 'react';
import { useRevealOnce } from '../../hooks/useRevealOnce';
import { formatBytes } from '../../utils/formatBytes';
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
import { SkeletonBlock } from '../state';
import { Tag } from '../Tag';
import { OutgoingSessionMessage } from './agent-message/OutgoingSessionMessage';
import { hasStationControlCallRow } from './agent-message/station-control-calls';
import {
  appearanceProposalResult,
  isAppearanceProposalCall,
} from './appearance-proposal-result';
import {
  boundedToolResultText,
  fullToolResultText,
} from './bounded-tool-result';
import { ClaudeArtifactCard } from './ClaudeArtifactCard';
import { claudeArtifactLinkOf } from './claude-artifact-link';
import { DeviceAccessProposalCard } from './DeviceAccessProposalCard';
import {
  deviceAccessProposalId,
  isDeviceAccessProposalCall,
} from './device-access-proposal-result';
import { LoadFullContent } from './LoadFullContent';
import { transcriptMcpToolRef } from './mcp-app-tool-ref';
import { useStationSessionTitle } from './station-session-titles';
import type { ToolApprovalHandler } from './ToolApprovalControls';
import { ToolCallElapsed } from './ToolCallElapsed';
import { TranscriptAppTools } from './TranscriptAppTools';
import {
  callLabel,
  classifyToolCall,
  describedCommandParts,
  engineToolActivityOf,
  isToolCallActive,
  isToolCallAwaitingApproval,
  TOOL_CALL_OUTCOME_WORDS,
  type ToolCallKind,
  toolCallOutcomes,
  toolCallPhase,
  toolCallServerLabel,
} from './tool-call-labels';
import type { ToolCallLike } from './tool-call-runs';
import { toolDisplayView } from './tool-display-view';
import { useApprovalContent } from './useApprovalContent';
import { useCallWithObservedRunning } from './useObservedRunningToolCalls';

const loadToolApprovalControls = () => import('./ToolApprovalControls');
const loadTranscriptMCPApp = () => import('./TranscriptMCPApp');
const loadAppearanceProposalCard = () =>
  import('./AppearanceProposalCard').then((module) => ({
    default: module.AppearanceProposalCard,
  }));

import './ToolCallDetails.css';
import './StationToolGlyph.css';

/**
 * Flat `tool-invocation` shape — the single chat tool-part vocabulary shared by
 * the orchestration live path, the AI-SDK streaming path, the SDK refresh path
 * (`mapConversationMessages`), and the durable runtime-event projection. The
 * `input`/`output`/`errorText` fields cover the SDK refresh part naming; the
 * `args`/`result`/`error` fields cover the live + projection naming.
 */
export interface ToolCallData {
  type: string;
  toolCallId?: string;
  name?: string;
  toolName?: string;
  /** The engine's own category (ACP `ToolKind`), when it reported one. */
  toolKind?: string;
  /** The engine's own display names for the tool and its server. */
  toolTitle?: string;
  toolServerTitle?: string;
  server?: string;
  originalName?: string;
  purpose?: string;
  args?: any;
  input?: any;
  result?: any;
  output?: any;
  error?: string;
  errorText?: string;
  /** A station-control refusal, kept whole by Station (history reads). */
  stationControlRefusal?: StationControlRefusalView;
  /** A Claude Code Artifact publish's page; see `claude-artifact-link.ts`. */
  claudeArtifact?: unknown;
  appearanceProposal?: unknown;
  mcpAppPreview?: McpAppPreviewReference;
  state?: string;
  progressMessage?: string;
  /** When the call started (ISO), for a running row's elapsed time. */
  startedAt?: string;
  outputTruncated?: boolean;
  needsApproval?: boolean;
  approvalId?: string;
  /** #2316: the thread of the request that set `approvalId`. */
  approvalThreadId?: string;
  approvalEventId?: string;
  /** See `MessagePart.approvalContentEvent`. */
  approvalContentEvent?: CanonicalRuntimeEvent;
  /** See `MessagePart.contentThreadId`. */
  contentThreadId?: string;
  /** See `MessagePart.approvalToolName` — what the session grant names. */
  approvalToolName?: string;
  /** #2915/#2916: what a session answer grants; see `MessagePart`. */
  approvalSessionGrant?: ToolRequestSessionGrant;
  approvalOnceUnavailable?: true;
  allowedDecisions?: AllowedApprovalDecision[];
  approvalServerGrant?: ToolRequestServerGrant;
  approvalRuleGrant?: ToolRequestRuleGrant;
  approvalAllGrant?: true;
  cancelled?: boolean;
  approvalStatus?:
    | 'auto-approved'
    | 'user-approved'
    | 'user-denied'
    | 'policy-denied';
}

/**
 * #2316: how an approval decision landed. `already-settled` means Station
 * refused it because the request is no longer open (answered elsewhere,
 * closed by the engine, cancelled, or expired) — verified against the
 * request itself, not inferred from an error.
 */
export type { ToolApprovalOutcome } from './ToolApprovalControls';

interface ToolCallDisplayProps {
  toolCall: ToolCallData;
  /**
   * #2316: resolves when Station accepted the decision (or found it already
   * settled), rejects when it did not. The card stays actionable and says so
   * on rejection.
   */
  onApprove?: ToolApprovalHandler;
  showDetails?: boolean;
  sessionId?: string;
}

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
function ToolCallRow({
  toolCall,
  onApprove,
  showDetails = true,
  appTools,
}: ToolCallDisplayProps & { appTools: ReadonlySet<string> }) {
  // `null` until the user toggles the row: until then it follows
  // `openByDefault` below, so a pending multi-line command opens and the row
  // closes again once the request settles. A toggle on a pending request is
  // remembered by request, so it survives the strip card becoming the
  // transcript row (a different component instance).
  const toggleKey =
    toolCall.needsApproval && toolCall.approvalId
      ? `${toolCall.approvalThreadId ?? ''}:${toolCall.approvalId}`
      : undefined;
  // Only a request still awaiting its answer restores a remembered toggle:
  // a call that went on to fail (or settle at all) opens collapsed, like
  // every other settled row, even if its approval card had been expanded.
  const [userExpanded, setUserExpanded] = useState<boolean | null>(() =>
    toggleKey && isToolCallAwaitingApproval(toolCall)
      ? (approvalToggles.get(toggleKey) ?? null)
      : null,
  );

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
  // The flags beside the label (Failed, Cancelled, No result recorded, User
  // denied, Blocked by Station) come from `toolCallOutcomes`: one derivation.
  const outcomes = toolCallOutcomes({ ...toolCall, outputTruncated });
  const toolTitle = toolCall.toolTitle;
  const label = useMemo(
    () =>
      callLabel(kind, toolName, args, phase, {
        server,
        sessionTitle,
        title: toolTitle,
      }),
    [kind, toolName, args, phase, server, sessionTitle, toolTitle],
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
  // #6861: the approval controls ask about a project's Claude file in words.
  const hasDetail =
    toolName !== CLAUDE_WORKSPACE_RULES_TOOL &&
    (Boolean(hasArgs) || result !== undefined || Boolean(error));
  const allowDetails = showDetails || (awaitingApproval && Boolean(onApprove));

  // #3382: every pending call that has something to show opens its details,
  // so what is being approved is on screen next to Allow and Deny. The label
  // can hide part of it in too many ways to detect them all: a first line
  // with "(+N lines)", a cut ("…"), characters it drops, and a CSS ellipsis
  // at narrow widths. The user can still collapse it (remembered per request).
  const openByDefault = awaitingApproval && Boolean(onApprove) && hasDetail;
  const isExpanded = userExpanded ?? openByDefault;
  const toggleExpanded = () => {
    setUserExpanded(!isExpanded);
    if (toggleKey) rememberToggle(toggleKey, !isExpanded);
  };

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
          {outcome.word}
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
        <div className="tool-call__actions">
          <LazyBoundary
            load={loadToolApprovalControls}
            shareAcrossMounts
            surface={{
              id: 'tool-approval-controls',
              label: 'approval controls',
            }}
            pending={
              <SkeletonBlock count={1} label="Loading approval controls" />
            }
            componentProps={{
              request: {
                requestId: toolCall.approvalId ?? '',
                threadId: toolCall.approvalThreadId,
                requestEventId: toolCall.approvalEventId,
              },
              onApprove,
              toolCall,
              contentGate,
              allowedDecisions:
                contentGate.status === 'ready'
                  ? contentGate.allowedDecisions
                  : toolCall.allowedDecisions,
              summary: label,
              details: hasDetail ? (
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
              ) : null,
            }}
          />
        </div>
      )}
    </div>
  );
}

function ToolCallDetails({
  id,
  server,
  toolName,
  originalName,
  args,
  result,
  error,
  refusal,
  failed,
  cancelled,
  unresolved,
  approvalStatus,
  lastProgress,
}: {
  id: string;
  server?: string;
  toolName: string;
  originalName?: string;
  args: any;
  result?: any;
  error?: string;
  refusal?: StationControlRefusalView;
  /** The call reached a failure terminal (`state: 'error'`), which an engine
   * can report with its output and no separate error text. */
  failed?: boolean;
  cancelled?: boolean;
  /** station#1558 — the session ended with this call still open. */
  unresolved?: boolean;
  approvalStatus?: ToolCallData['approvalStatus'];
  /** The final tool.progress message of a settled call — historical record,
   * shown here rather than as a collapsed line that would read as live. */
  lastProgress?: string;
}) {
  const mcpRef = parseMcpToolRef(
    toolName.replace(/^mcp__([^/]+?)__(?=[^/]+$)/, '$1/'),
  );
  const detailServer = server || mcpRef?.serverId;
  const detailTool =
    mcpRef && mcpRef.serverId === detailServer ? mcpRef.toolName : toolName;
  const [showFullResult, setShowFullResult] = useState(false);
  // A shell-style `command` argument renders as its own readable, wrapped
  // monospace block instead of going through the generic JSON dump — inside
  // `JSON.stringify`, a command containing quotes (`git commit -m "fix"`)
  // becomes an unreadable escaped string (`"git commit -m \"fix\""`). The
  // raw string, printed as-is, keeps its quotes literal.
  const isArgsObject = args && typeof args === 'object';
  const commandValue =
    isArgsObject && typeof args.command === 'string' ? args.command : undefined;
  // The same holds for any multi-line text argument (a file body, a patch,
  // a loaded spilled value): inside JSON its line breaks read as `\n`. Each
  // shows as its own block under its own name; the rest stays JSON.
  const textArgs: Array<[string, string]> =
    isArgsObject && !Array.isArray(args)
      ? Object.entries(args).filter(
          (entry): entry is [string, string] =>
            entry[0] !== 'command' &&
            typeof entry[1] === 'string' &&
            entry[1].includes('\n'),
        )
      : [];
  const blockKeys = new Set(textArgs.map(([key]) => key));
  if (commandValue !== undefined) blockKeys.add('command');
  const remainingArgs =
    blockKeys.size === 0 || !isArgsObject
      ? args
      : Object.fromEntries(
          Object.entries(args).filter(([key]) => !blockKeys.has(key)),
        );
  const hasRemainingArgs =
    remainingArgs && typeof remainingArgs === 'object'
      ? Object.keys(remainingArgs).length > 0
      : Boolean(remainingArgs);
  // archive#3507: `remainingArgs` can already be a string, the
  // same way `result` below can — `ToolStartedEvent.arguments` is `unknown`,
  // `runtime-event-projection.ts` passes it through unchanged (`args:
  // ev.arguments`), and an ACP-connected engine's `resolveToolArguments` can
  // hand back a raw, unstringified string (`stringifyRawValue`'s own
  // docblock: "Strings pass through."). `isArgsObject` is false for a
  // string, so it reaches here as `remainingArgs` untouched — the same
  // double-encode the `command` special case above this function exists to
  // avoid, just on the generic path that special case doesn't cover.
  // `buildToolInputDisplay` (`event-entry/utils.ts`) already guards this
  // exact shape for the monitoring surface's args display.
  const argsJson = useMemo(
    () =>
      typeof remainingArgs === 'string'
        ? remainingArgs
        : JSON.stringify(remainingArgs, null, 2),
    [remainingArgs],
  );
  // Restored results are already strings while the live path can carry raw
  // objects (archive#3507). The bounded collector preserves that distinction
  // without eagerly allocating a complete JSON rendering for the live shape.
  const boundedResult = useMemo(() => boundedToolResultText(result), [result]);
  const fullResult = useMemo(
    () => (showFullResult ? fullToolResultText(result) : undefined),
    [result, showFullResult],
  );

  // The truthful terminal status — claimed only when a terminal outcome was
  // actually observed (a result or an error); an unresolved call gets no
  // status line rather than an invented one.
  const status =
    error || failed
      ? TOOL_CALL_OUTCOME_WORDS.failed
      : cancelled
        ? TOOL_CALL_OUTCOME_WORDS.cancelled
        : // station#1558: checked BEFORE the `result` arm — the unresolved
          // row's `result` is the sentence explaining that there is no
          // result, and reading it as one would print "Success".
          unresolved
          ? TOOL_CALL_OUTCOME_WORDS.noResult
          : result !== undefined
            ? TOOL_CALL_OUTCOME_WORDS.success
            : null;

  const showArgs = blockKeys.size === 0 || hasRemainingArgs;
  // #3382: the raw views are what an approval is decided from, so a bidi
  // override or zero-width character in them is shown, never applied.
  const hiddenWarning =
    commandValue !== undefined && hasHiddenCharacters(commandValue)
      ? 'This command contains hidden characters, shown below as «U+…».'
      : textArgs.some(
            ([key, text]) =>
              hasHiddenCharacters(key) || hasHiddenCharacters(text),
          ) ||
          (showArgs &&
            typeof argsJson === 'string' &&
            hasHiddenCharacters(argsJson))
        ? 'These arguments contain hidden characters, shown below as «U+…».'
        : undefined;

  // A station-control refusal's sentence is written for a person, so that
  // is what the row shows first.
  const rawOutcome = (
    <>
      {result !== undefined && (
        <div className="tool-call__section">
          <strong>Response:</strong>
          <pre
            className="tool-call__code tool-call__code--scrollable"
            // Citable as the tool's output; the message it belongs to is
            // the enclosing bubble's citation scope.
            data-citation-source={id ? 'tool' : undefined}
            data-citation-tool-call={id || undefined}
          >
            {fullResult ?? boundedResult.head}
            {!showFullResult && boundedResult.truncated && (
              <>
                <span className="tool-call__preview-note">
                  {/* Names its subject: a row can also carry the upstream
                      "Output truncated" badge, which says the engine withheld
                      data before it ever arrived. This one says only that the
                      preview is showing part of what DID arrive. */}
                  {'\n'}… {formatBytes(boundedResult.withheldBytes)}
                  {' not shown in this preview — '}
                  <button
                    type="button"
                    className="tool-call__approve-btn tool-call__approve-btn--secondary"
                    onClick={() => setShowFullResult(true)}
                  >
                    Show full result
                  </button>
                  {'\n'}
                </span>
                {boundedResult.tail}
              </>
            )}
          </pre>
        </div>
      )}
      {error && (
        <div className="tool-call__section tool-call__section--error">
          <strong>Tool error</strong>
          <pre className="tool-call__code tool-call__code--error">{error}</pre>
        </div>
      )}
    </>
  );

  return (
    <div className="tool-call__details">
      {hiddenWarning && (
        <p className="tool-call__hidden-warning" role="note">
          {hiddenWarning}
        </p>
      )}
      {commandValue !== undefined && (
        <div className="tool-call__section">
          <strong>Command:</strong>
          <pre className="tool-call__code tool-call__code--command" dir="ltr">
            <RevealedText text={commandValue} />
          </pre>
        </div>
      )}
      {showArgs && (
        <div className="tool-call__section">
          <strong>Arguments:</strong>
          <pre className="tool-call__code" dir="ltr">
            {typeof argsJson === 'string' ? (
              <RevealedText text={argsJson} />
            ) : (
              argsJson
            )}
          </pre>
        </div>
      )}
      {/* The short arguments (a path) come first; long text after. */}
      {textArgs.map(([key, text]) => (
        <div className="tool-call__section" key={key}>
          <strong dir="ltr">
            <RevealedText text={key} />:
          </strong>
          <pre className="tool-call__code tool-call__code--text" dir="ltr">
            <RevealedText text={text} />
          </pre>
        </div>
      ))}
      {refusal ? (
        <>
          <div className="tool-call__section tool-call__section--error">
            <strong>Refused:</strong>
            <p className="tool-call__refusal">{refusal.message}</p>
          </div>
          {/* The envelope the agent received stays one click away. */}
          <details className="tool-call__raw">
            <summary>Raw response</summary>
            {rawOutcome}
          </details>
        </>
      ) : (
        rawOutcome
      )}
      {status && (
        <div
          className={`tool-call__status-footer${
            status === 'Failed' ? ' tool-call__status-footer--error' : ''
          }`}
        >
          {status === 'Success' ? '✓ ' : status === 'Failed' ? '✕ ' : ''}
          {status}
        </div>
      )}
      <div className="tool-call__meta">
        <span>
          <strong>ID:</strong> <code>{id}</code>
        </span>
        {detailServer && (
          <span>
            <strong>Server:</strong>{' '}
            <code dir="ltr">{isolateRightToLeft(detailServer, 0)}</code>
          </span>
        )}
        {detailTool && (
          <span>
            <strong>Tool:</strong>{' '}
            <code dir="ltr">{isolateRightToLeft(detailTool, 0)}</code>
          </span>
        )}
        {originalName && originalName !== `${server}_${toolName}` && (
          <span>
            <strong>Original Name:</strong> <code>{originalName}</code>
          </span>
        )}
        {approvalStatus === 'auto-approved' && (
          <span>
            <strong>Approval:</strong> Auto-approved
          </span>
        )}
        {approvalStatus === 'user-approved' && (
          <span>
            <strong>Approval:</strong> User approved
          </span>
        )}
        {lastProgress && (
          <em className="tool-call__last-progress">{lastProgress}</em>
        )}
      </div>
    </div>
  );
}

/**
 * #3419: a call that sends a message to another Session reads as that
 * message in the sender's transcript ("Sent to <Session>") rather than as a
 * generic tool row. A call still waiting on a grant keeps the ordinary row,
 * because that is where its Allow and Deny live.
 */
function ToolCallDisplayComponent(
  props: ToolCallDisplayProps & { appTools: ReadonlySet<string> },
) {
  // A Claude Code Artifact publish reads as the page it published. Any other
  // Artifact action, a failure, or a link that does not check out keeps the
  // ordinary row with its raw result.
  if (isAppearanceProposalCall(props.toolCall)) {
    return (
      <LoadFullContent
        threadId={props.toolCall.contentThreadId}
        value={{ output: props.toolCall.output ?? props.toolCall.result }}
      >
        {(full) => {
          const proposal = appearanceProposalResult(
            full
              ? { ...props.toolCall, result: undefined, output: full.output }
              : props.toolCall,
          );
          return (
            <>
              <ToolCallRow {...props} />
              {proposal && (
                <LazyBoundary
                  key={proposal.id}
                  load={loadAppearanceProposalCard}
                  pending={
                    <SkeletonBlock
                      label="Loading appearance proposal"
                      count={1}
                    />
                  }
                  componentProps={{ proposal, sessionId: props.sessionId }}
                />
              )}
            </>
          );
        }}
      </LoadFullContent>
    );
  }
  if (isDeviceAccessProposalCall(props.toolCall)) {
    return (
      <LoadFullContent
        threadId={props.toolCall.contentThreadId}
        value={{ output: props.toolCall.output ?? props.toolCall.result }}
      >
        {(full) => {
          const id = deviceAccessProposalId(
            full?.output ?? props.toolCall.output ?? props.toolCall.result,
          );
          return (
            <>
              <ToolCallRow {...props} />
              {id && <DeviceAccessProposalCard key={id} id={id} />}
            </>
          );
        }}
      </LoadFullContent>
    );
  }
  const artifact = claudeArtifactLinkOf(props.toolCall);
  if (artifact) return <ClaudeArtifactCard link={artifact} />;
  return hasStationControlCallRow(props.toolCall) &&
    !isToolCallAwaitingApproval(props.toolCall) &&
    props.toolCall.approvalStatus !== 'user-denied' &&
    props.toolCall.approvalStatus !== 'policy-denied' ? (
    <OutgoingSessionMessage
      toolCall={props.toolCall}
      senderSessionId={props.sessionId}
    />
  ) : (
    <ToolCallRow {...props} />
  );
}

/**
 * #3382: raw text exactly as written, except that each hidden character (a
 * bidi control, a zero-width character, a control other than LF and tab) is
 * shown as its own muted «U+XXXX» token instead of being applied. The DOM
 * text is then the value in logical order.
 */
export function RevealedText({ text }: { text: string }) {
  const segments = useMemo(() => revealHiddenCharacters(text), [text]);
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          isolateRightToLeft(segment.text, index)
        ) : (
          <span
            // Segments are positions in one string and never reorder.
            key={index}
            className="tool-call__hidden-char"
            title={`Hidden character: ${segment.name}. Shown here instead of being applied.`}
          >
            {segment.token}
          </span>
        ),
      )}
    </>
  );
}

/** A maximal run of right-to-left letters (Hebrew, Arabic, Syriac, Thaana,
 * N'Ko, …), with their combining marks. Nothing else: no spaces, digits,
 * punctuation or Latin. */
const RIGHT_TO_LEFT_RUN =
  /([\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]+)/u;

/**
 * #3382: each run of right-to-left letters in its own `<bdi>`, inside a
 * left-to-right block, so the run reads right to left inside itself and
 * nothing else moves. Only the letters are isolated: wrapping a whole word
 * moved its Latin part too, so `echo שלום;rm` read as "echo rm;…" and
 * `שלום/../../etc/passwd` as "etc/passwd/../../…". Unisolated, the runs
 * reorder their neighbours (`cp שלום עולם` shows its arguments swapped).
 */
function isolateRightToLeft(text: string, key: number): React.ReactNode {
  const parts = text.split(RIGHT_TO_LEFT_RUN);
  if (parts.length === 1) return text;
  return parts.map((part, index) =>
    // `split` with a capture puts every run at an odd index.
    index % 2 === 1 ? (
      // Parts are positions in one string and never reorder.
      <bdi key={`${key}:${index}`}>{part}</bdi>
    ) : (
      part
    ),
  );
}

/** Remembered expand/collapse choices on pending requests, by request. */
const approvalToggles = new Map<string, boolean>();
const MAX_REMEMBERED_TOGGLES = 100;

function rememberToggle(key: string, expanded: boolean): void {
  approvalToggles.delete(key);
  approvalToggles.set(key, expanded);
  if (approvalToggles.size > MAX_REMEMBERED_TOGGLES) {
    const oldest = approvalToggles.keys().next().value;
    if (oldest !== undefined) approvalToggles.delete(oldest);
  }
}

export const ToolCallDisplay = memo(function ToolCallDisplay(
  props: ToolCallDisplayProps,
) {
  // A call still running in the background reads as running, as its tool
  // batch and the Agents pane read it, not as "No result recorded".
  // ToolCallData is the narrower view of the same transcript part.
  const toolCall = useCallWithObservedRunning(
    props.toolCall as ToolCallLike,
  ) as ToolCallData;
  return (
    <TranscriptAppTools calls={[toolCall]}>
      {(appTools) => (
        <ToolCallDisplayComponent
          {...props}
          toolCall={toolCall}
          appTools={appTools}
        />
      )}
    </TranscriptAppTools>
  );
});
