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
import { approvalDecisionBody } from '@kontourai/station-shared/input-request';
import {
  SESSION_ALL_GRANT_LABEL,
  STATION_BROWSER_SERVER_GRANT_LABEL,
  type ToolRequestRuleGrant,
  type ToolRequestServerGrant,
  type ToolRequestSessionGrant,
  toolRequestGrantLabel,
  toolRequestSessionGrant,
} from '@kontourai/station-shared/tool-request-preview';
import {
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  type ApprovalAnswerReference,
  readApprovalAnswerState,
  subscribeApprovalAnswers,
} from '../../hooks/orchestration/answerRequest';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useRevealOnce } from '../../hooks/useRevealOnce';
import { formatBytes } from '../../utils/formatBytes';
import { describeStationFailure } from '../../utils/stationFailure';
import { attentionWord } from '../../views/home/work-status';
import { AutomationUntrustedMarker } from '../AutomationUntrustedMarker';
import { useAutomationChatHeld } from '../automationNewItems';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import {
  DiscardGlyph,
  DocumentGlyph,
  EditGlyph,
  PauseGlyph,
  PlugGlyph,
  SearchGlyph,
  TerminalGlyph,
} from '../icons/Glyph';
import { StationMarkGlyph } from '../icons/StationMarkGlyph';
import { LazyBoundary } from '../LazyBoundary';
import { ErrorState, SkeletonBlock } from '../state';
import { useApprovalSheet } from './ApprovalSheetContext';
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
import { DecisionActionRow, DecisionButtons } from './InputRequestDecision';
import { LoadFullContent } from './LoadFullContent';
import { transcriptMcpToolRef } from './mcp-app-tool-ref';
import {
  RequestSheet,
  RequestSheetTrigger,
  useRequestSheet,
} from './RequestSheet';
import { useStationSessionTitle } from './station-session-titles';
import { ToolCallElapsed } from './ToolCallElapsed';
import { TranscriptAppTools } from './TranscriptAppTools';
import {
  callLabel,
  classifyToolCall,
  isToolCallActive,
  isToolCallAwaitingApproval,
  type ToolCallKind,
  toolCallPhase,
} from './tool-call-labels';
import type { ToolCallLike } from './tool-call-runs';
import { toolDisplayView } from './tool-display-view';
import {
  type ApprovalContentGate,
  useApprovalContent,
} from './useApprovalContent';
import { useCallWithObservedRunning } from './useObservedRunningToolCalls';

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
export type ToolApprovalOutcome = 'answered' | 'already-settled';

type ToolApprovalHandler = (
  action:
    | 'once'
    | 'trust'
    | 'trust-server'
    | 'trust-rule'
    | 'trust-all'
    | 'deny',
) => undefined | Promise<ToolApprovalOutcome | undefined>;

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

/** The row's kind glyph: decorative, except Station's mark, named "Station". */
export function ToolCallGlyph({
  kind,
  className,
}: {
  kind: ToolCallKind;
  className?: string;
}) {
  const Glyph = KIND_GLYPH[kind];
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
  const denied =
    approvalStatus === 'user-denied' || approvalStatus === 'policy-denied';
  const phase = toolCallPhase(toolCall);
  // The one "executing now" rule (`isToolCallActive`): verb, highlight and
  // live progress line all follow it.
  const running = isToolCallActive(toolCall);
  // Every other unresolved outcome already carries a badge below (Cancelled,
  // User denied, Blocked by Station; a plain failure is its own `failed`
  // phase with a Failed badge). This is the one that does not: dispatched,
  // and no completion event ever arrived.
  const unresolvedWithoutOutcome =
    phase === 'unresolved' && !failed && !cancelled && !denied && !unresolved;
  const label = useMemo(
    () => callLabel(kind, toolName, args, phase, { server, sessionTitle }),
    [kind, toolName, args, phase, server, sessionTitle],
  );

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
  const toggleExpanded = () => {
    setUserExpanded(!isExpanded);
    if (toggleKey) rememberToggle(toggleKey, !isExpanded);
  };

  const lineContent = (
    <>
      <ToolCallGlyph kind={kind} className="tool-call__glyph" />
      {/* Right-to-left words isolated, as in the details, so the label and
          the details show the same word order. */}
      <span
        className={
          running
            ? 'tool-call__label tool-call__label--active'
            : 'tool-call__label'
        }
      >
        {isolateRightToLeft(label, 0)}
      </span>
      {purpose && <span className="tool-call__purpose">Why: {purpose}</span>}
      {failed &&
        approvalStatus !== 'policy-denied' &&
        approvalStatus !== 'user-denied' && (
          <span className="tool-call__status-badge tool-call__status-badge--error">
            Failed
          </span>
        )}
      {cancelled && !failed && (
        <span className="tool-call__status-badge">Cancelled</span>
      )}
      {unresolved && !failed && !cancelled && (
        // station#1558: distinct from "No result recorded" below, which is
        // inferred from a start with no terminal event at all. This one is
        // REPORTED: the engine session ended with the call open, so the
        // absence is a fact Station observed rather than one it noticed.
        <span className="tool-call__status-badge">No result was reported</span>
      )}
      {approvalStatus === 'user-denied' && (
        <span className="tool-call__status-badge tool-call__status-badge--error">
          User denied
        </span>
      )}
      {approvalStatus === 'policy-denied' && (
        // archive#3117: worded for the AUTHORITY that refused the call, not
        // the verdict — `deny` (pre-tool-policy.ts) stamps this same
        // marker on all eight `ToolDenialReason` values, and two of them (a
        // stale-generation race, a fail-closed evaluator crash) are not a
        // deliberate policy verdict. "Blocked by Station" is true for every
        // one of the eight; "Policy denied" was not.
        <span className="tool-call__status-badge tool-call__status-badge--warning">
          Blocked by Station
        </span>
      )}
      {unresolvedWithoutOutcome && (
        // A call the transcript saw START and never saw end — a turn
        // interrupted by a disconnect leaves `state: 'call'` in the durable
        // events. Without this the row would read as a proposal that was
        // never acted on, which is a different (and equally untrue) claim
        // from the one the past tense used to make.
        <span className="tool-call__status-badge">No result recorded</span>
      )}
      {outputTruncated && (
        <span className="tool-call__status-badge tool-call__status-badge--warning">
          Output truncated
        </span>
      )}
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

  // What a session grant would be for: the tool name the REQUEST reported
  // (projected as `approvalToolName`), never the row's `toolName`, which for a
  // nameless ACP or Codex call is display text — a whole command line. A
  // registry-route part carries no request binding and names its own tool.
  const grantToolName = toolCall.approvalThreadId
    ? toolCall.approvalToolName
    : toolCall.toolName;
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
              {isExpanded ? '⌄' : '›'}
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
          }}
        />
      )}
      {contentLoader}
      {awaitingApproval && onApprove && (
        <div className="tool-call__actions">
          <ToolApprovalControls
            request={{
              requestId: toolCall.approvalId ?? '',
              threadId: toolCall.approvalThreadId,
              requestEventId: toolCall.approvalEventId,
            }}
            onApprove={onApprove}
            contentGate={contentGate}
            grantToolName={grantToolName}
            serverGrant={
              contentGate.serverGrant ?? toolCall.approvalServerGrant ?? 'none'
            }
            ruleGrant={
              contentGate.ruleGrant === undefined
                ? toolCall.approvalRuleGrant
                : (contentGate.ruleGrant ?? undefined)
            }
            allGrant={
              contentGate.allGrant ?? toolCall.approvalAllGrant === true
            }
            sessionGrant={
              // Grants derive from the resolved request once it is loaded.
              // A registry-route part (no request binding) is judged by its
              // tool name alone. An orchestration request without the
              // projected grant offers none: the adapter judges it from
              // fields the name does not carry, so the name could offer a
              // grant the adapter refuses.
              contentGate.sessionGrant ??
              toolCall.approvalSessionGrant ??
              (toolCall.approvalThreadId
                ? 'none'
                : toolRequestSessionGrant({ toolName: grantToolName }))
            }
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
        </div>
      )}
    </div>
  );
}

/**
 * #2316: a decision is not done until Station accepts it. While it is in
 * flight the buttons are disabled (a second click would answer a request the
 * first may already have settled). A confirmed refusal re-enables them; an
 * uncertain delivery stays disabled until inspection confirms the request.
 * After success they stay disabled until the durable
 * `request.resolved` settles the row and unmounts this control.
 */
type ApprovalPhase =
  | 'idle'
  | 'sending'
  | 'sent'
  | 'already-settled'
  | 'unconfirmed';

/**
 * The decision body a gate allows: the full body once the request is loaded
 * (or needed no loading), Deny alone until then. Declining needs no content.
 */
function gatedDecisionBody(
  gate: ApprovalContentGate | undefined,
  grantLabel: string | undefined,
  serverGrant: ToolRequestServerGrant,
  ruleGrant: ToolRequestRuleGrant | undefined,
  allGrant: boolean,
) {
  const body = approvalDecisionBody(
    grantLabel,
    serverGrant === 'server' ? STATION_BROWSER_SERVER_GRANT_LABEL : undefined,
    ruleGrant?.label,
    allGrant ? SESSION_ALL_GRANT_LABEL : undefined,
  );
  return !gate || gate.allowable
    ? body
    : {
        ...body,
        options: body.options.filter((option) => option.effect === 'deny'),
      };
}

/** Loading and failure of an approval's out-of-line content. */
function ApprovalContentStatus({ gate }: { gate?: ApprovalContentGate }) {
  const reason =
    useOptionalConversationConnection()?.record?.answeringDeniedReason;
  if (reason) return <p className="tool-call__approval-loading">{reason}</p>;
  if (!gate || gate.status === 'not-needed' || gate.status === 'ready')
    return null;
  if (gate.status === 'loading')
    return (
      <div className="tool-call__approval-loading">
        {/* Why there is no Allow yet; the skeleton is the wait itself. */}
        <p>Allow is offered once the full request has loaded.</p>
        <SkeletonBlock count={1} label="Loading the full request" />
      </div>
    );
  return (
    <ErrorState
      variant="compact"
      title="The full request could not be loaded"
      description="It cannot be allowed until it has loaded. You can still deny it."
      action={<Button onClick={gate.retry}>Retry</Button>}
    />
  );
}

/** The decision lifecycle above, shared by the inline buttons and the sheet. */
function useApprovalDecision(
  onApprove: ToolApprovalHandler,
  onCheck?: () => Promise<'pending' | 'already-settled'>,
  reference?: ApprovalAnswerReference,
) {
  const target = useOptionalConversationConnection();
  const denied = Boolean(
    target?.record?.readOnly || target?.record?.answeringDeniedReason,
  );
  reference = reference
    ? { ...reference, authorityKey: target?.requestScope?.authorityKey }
    : undefined;
  const admission = useRef(false);
  const checkingRef = useRef(false);
  const [checking, setChecking] = useState(false);
  const [localPhase, setPhase] = useState<ApprovalPhase>('idle');
  const shared = useSyncExternalStore(subscribeApprovalAnswers, () =>
    reference ? readApprovalAnswerState(reference) : null,
  );
  const phase = shared?.phase ?? localPhase;
  const previousShared = useRef(shared);
  useEffect(() => {
    const recovered =
      (previousShared.current?.phase === 'unconfirmed' ||
        previousShared.current?.phase === 'sent') &&
      shared === null;
    previousShared.current = shared;
    if (
      shared?.phase === 'already-settled' &&
      localPhase !== 'already-settled'
    ) {
      admission.current = true;
      setPhase('already-settled');
      setFailure(null);
      setChosen(undefined);
    } else if (
      recovered &&
      (localPhase === 'unconfirmed' || localPhase === 'sent')
    ) {
      admission.current = false;
      setPhase('idle');
      setFailure(null);
      setChosen(undefined);
    }
  }, [shared, localPhase]);

  const [localFailure, setFailure] = useState<{
    summary: string;
    detail?: string;
  } | null>(null);
  const [localChosen, setChosen] = useState<
    'once' | 'trust' | 'trust-server' | 'trust-rule' | 'trust-all' | 'deny'
  >();
  const chosen = shared
    ? shared.decision === 'decline'
      ? 'deny'
      : shared.decision === 'acceptForSession'
        ? shared.sessionGrantScope === 'server'
          ? 'trust-server'
          : shared.sessionGrantScope === 'rule'
            ? 'trust-rule'
            : shared.sessionGrantScope === 'all'
              ? 'trust-all'
              : 'trust'
        : 'once'
    : localChosen;
  const failure =
    localFailure ??
    (shared?.phase === 'unconfirmed'
      ? {
          summary:
            'Station has not confirmed this decision. Check its status before trying again.',
        }
      : null);
  const decide = (
    action:
      | 'once'
      | 'trust'
      | 'trust-server'
      | 'trust-rule'
      | 'trust-all'
      | 'deny',
  ) => {
    if (denied || phase !== 'idle' || admission.current) return;
    admission.current = true;
    setChosen(action);
    setPhase('sending');
    setFailure(null);
    // The handler is called in the click, and the buttons are disabled before
    // it returns, so a second click cannot race it. The request itself may
    // leave a tick later: the answer path is loaded on demand
    // (`useToolApproval`). Only the outcome is awaited here.
    let sent: ReturnType<ToolApprovalHandler>;
    try {
      sent = onApprove(action);
    } catch (error) {
      sent = Promise.reject(error);
    }
    Promise.resolve(sent).then(
      (outcome) =>
        setPhase(outcome === 'already-settled' ? 'already-settled' : 'sent'),
      async (error: unknown) => {
        const unconfirmed =
          error instanceof Error &&
          'code' in error &&
          error.code === 'approval_delivery_unconfirmed';
        setPhase(unconfirmed ? 'unconfirmed' : 'idle');
        admission.current = unconfirmed;
        const translated = describeStationFailure(error, target?.station);
        if (
          unconfirmed &&
          reference &&
          readApprovalAnswerState(reference)?.phase !== 'unconfirmed'
        )
          return;
        setFailure({
          summary: translated.body,
        });
      },
    );
  };
  const runCheck = async (manual: boolean): Promise<'settled' | 'pending'> => {
    if (!onCheck || checkingRef.current) return 'pending';
    checkingRef.current = true;
    if (manual) setChecking(true);
    try {
      const outcome = await onCheck();
      setPhase(outcome === 'pending' ? 'idle' : 'already-settled');
      admission.current = outcome !== 'pending';
      setFailure(null);
      return 'settled';
    } catch (error) {
      if (manual) {
        setFailure({
          summary: describeStationFailure(error, target?.station).body,
        });
      }
      return 'pending';
    } finally {
      checkingRef.current = false;
      if (manual) setChecking(false);
    }
  };
  const backgroundCheck = useBackgroundStatusReconciliation({
    active: Boolean(onCheck) && (phase === 'sent' || phase === 'unconfirmed'),
    resetKey: `${reference?.apiBase ?? ''}:${reference?.authorityKey ?? ''}:${reference?.threadId ?? ''}:${reference?.requestId ?? ''}:${reference?.requestEventId ?? ''}:${phase}`,
    initialDelayMs: phase === 'unconfirmed' ? 2_000 : 2_500,
    intervalsMs: [2_000, 4_000, 8_000],
    check: () => runCheck(false),
  });
  const check = onCheck
    ? async () => {
        await runCheck(true);
      }
    : undefined;
  return {
    phase,
    failure,
    decide,
    chosen,
    checking,
    check,
    showSentCheck: phase === 'sent' && backgroundCheck.exhausted,
    busy: denied || phase !== 'idle',
  };
}

function ApprovalDecisionStatus({
  phase,
  failure,
  check,
  checking,
  showSentCheck,
}: {
  phase: ApprovalPhase;
  failure: { summary: string; detail?: string } | null;
  check?: () => Promise<void>;
  checking?: boolean;
  showSentCheck?: boolean;
}) {
  // The chosen button already reads "Allowing…" / "Denying…" while a
  // decision is in flight, so no sentence or extra row interrupts the normal
  // happy path. Accepted decisions reconcile quietly in the background and
  // offer Check status only if background checks exhaust without settling.
  return (
    <>
      {phase === 'sent' && showSentCheck && check && (
        <p className="tool-call__approve-status">
          <Button pending={checking} onClick={() => void check()}>
            Check status
          </Button>
        </p>
      )}
      {phase === 'already-settled' && (
        <p className="tool-call__approve-status" role="status">
          Already answered.
        </p>
      )}
      {failure && (
        <div className="tool-call__approve-error" role="alert">
          <p>
            {phase === 'unconfirmed'
              ? 'Delivery is not confirmed.'
              : phase === 'sent'
                ? 'Current status is not confirmed.'
                : 'Your decision was not delivered.'}{' '}
            {failure.summary}
          </p>
          {phase === 'unconfirmed' && check && (
            <Button pending={checking} onClick={() => void check()}>
              Check status
            </Button>
          )}
          {failure.detail && (
            <details>
              <summary>Details</summary>
              <p>{failure.detail}</p>
            </details>
          )}
        </div>
      )}
    </>
  );
}

interface ToolApprovalControlProps {
  onApprove: ToolApprovalHandler;
  /** Allow is offered only once `contentGate.allowable` (see useApprovalContent). */
  contentGate?: ApprovalContentGate;
  serverGrant: ToolRequestServerGrant;
  /** The command-prefix choice, where the request offers one. */
  ruleGrant?: ToolRequestRuleGrant;
  /** Whether the request offers the session-wide grant. */
  allGrant?: boolean;
  reference?: ApprovalAnswerReference;
  onCheck?: () => Promise<'pending' | 'already-settled'>;
  /** The request's reported tool name — never the row's display name. */
  grantToolName?: string;
  sessionGrant: ToolRequestSessionGrant;
}

/**
 * #3331: a desktop answers in the row; a phone answers in the shared request
 * sheet, with the row itself as the persistent card. Only an awaiting row
 * mounts this, so the viewport subscription is per open request, not per
 * transcript row — and a request that settles unmounts it, closing any open
 * sheet with it.
 */
function ToolApprovalControls({
  summary,
  details,
  request,
  ...props
}: ToolApprovalControlProps & {
  summary: ReactNode;
  details: ReactNode;
  request: { requestId: string; threadId?: string; requestEventId?: string };
}) {
  const isMobile = useIsMobile();
  const approvalSheet = useApprovalSheet();
  const reference =
    approvalSheet?.apiBase !== undefined &&
    request.threadId &&
    request.requestEventId
      ? {
          apiBase: approvalSheet.apiBase,
          threadId: request.threadId,
          requestId: request.requestId,
          requestEventId: request.requestEventId,
        }
      : undefined;
  const check = approvalSheet ? () => approvalSheet.check(request) : undefined;
  // #5869: a held chat's approval says so where it is answered.
  const automationChatHeld = useAutomationChatHeld();
  const marker = <AutomationUntrustedMarker held={automationChatHeld} />;
  if (approvalSheet?.insideSheet)
    return (
      <ToolApprovalSheet
        {...props}
        reference={reference}
        onCheck={check}
        summary={summary}
        details={null}
        openGrouped={() => false}
        grouped
      />
    );
  return (
    <>
      {marker}
      {isMobile ? (
        <ToolApprovalSheet
          {...props}
          reference={reference}
          onCheck={check}
          summary={summary}
          details={details}
          marker={marker}
          openGrouped={() => approvalSheet?.show(request) ?? false}
        />
      ) : (
        <ToolApprovalButtons {...props} reference={reference} onCheck={check} />
      )}
    </>
  );
}

function ToolApprovalSheet({
  serverGrant,
  ruleGrant,
  allGrant = false,
  contentGate,
  reference,
  onApprove,
  onCheck,
  grantToolName,
  sessionGrant,
  summary,
  details,
  openGrouped,
  grouped = false,
  marker,
}: ToolApprovalControlProps & {
  summary: ReactNode;
  details: ReactNode;
  openGrouped: () => boolean;
  grouped?: boolean;
  /** #5869: shown inside the sheet too, where a phone answers it. */
  marker?: ReactNode;
}) {
  const {
    phase,
    failure,
    decide,
    chosen,
    busy,
    check,
    checking,
    showSentCheck,
  } = useApprovalDecision(onApprove, onCheck, reference);
  const sheet = useRequestSheet(true);
  // Accepted but not yet settled reads as in progress, not as a frozen
  // sheet: the row stays until the durable `request.resolved` removes it.
  const inFlight = phase === 'sending' || phase === 'sent';
  const grantLabel = toolRequestGrantLabel(grantToolName, sessionGrant);
  const status = (
    <ApprovalDecisionStatus
      phase={phase}
      failure={failure}
      check={check}
      checking={checking}
      showSentCheck={showSentCheck}
    />
  );
  const actions = (
    <DecisionActionRow
      body={gatedDecisionBody(
        contentGate,
        grantLabel,
        serverGrant,
        ruleGrant,
        allGrant,
      )}
      busy={busy}
      inFlight={inFlight}
      chosen={chosen}
      onChoose={decide}
    />
  );
  if (grouped)
    return (
      <>
        <ApprovalContentStatus gate={contentGate} />
        {actions}
        {status}
      </>
    );
  return (
    <>
      <RequestSheetTrigger
        ref={sheet.triggerRef}
        onClick={() => {
          if (!openGrouped()) sheet.show();
        }}
        compact
      />
      {!sheet.open && status}
      {sheet.open && (
        <RequestSheet
          title={attentionWord('approval')}
          subtitle={summary}
          onDismiss={sheet.dismiss}
          returnFocusTarget={sheet.triggerRef.current}
          actions={actions}
        >
          {marker}
          {details ?? <p className="request-sheet__status">{summary}</p>}
          <ApprovalContentStatus gate={contentGate} />
          {status}
        </RequestSheet>
      )}
    </>
  );
}

function ToolApprovalButtons({
  reference,
  onCheck,
  onApprove,
  contentGate,
  grantToolName,
  serverGrant,
  ruleGrant,
  allGrant = false,
  sessionGrant,
}: ToolApprovalControlProps) {
  const {
    phase,
    failure,
    decide,
    chosen,
    check,
    checking,
    showSentCheck,
    busy,
  } = useApprovalDecision(onApprove, onCheck, reference);
  // #2915/#2916: undefined where no session grant is offered.
  const grantLabel = toolRequestGrantLabel(grantToolName, sessionGrant);
  // #3390: the options come from the approval's decision body. #2316: the
  // session option's label is the same words as the toast and the inbox
  // card for the same grant, and names the REQUEST's tool, never the row's
  // `toolName`, which can be an ACP title — a whole command line.
  return (
    <>
      <ApprovalContentStatus gate={contentGate} />
      <DecisionButtons
        body={gatedDecisionBody(
          contentGate,
          grantLabel,
          serverGrant,
          ruleGrant,
          allGrant,
        )}
        busy={busy}
        inFlight={phase === 'sending' || phase === 'sent'}
        chosen={chosen}
        onChoose={decide}
      />
      <ApprovalDecisionStatus
        phase={phase}
        failure={failure}
        check={check}
        checking={checking}
        showSentCheck={showSentCheck}
      />
    </>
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
      ? 'Failed'
      : cancelled
        ? 'Cancelled'
        : // station#1558: checked BEFORE the `result` arm — the unresolved
          // row's `result` is the sentence explaining that there is no
          // result, and reading it as one would print "Success".
          unresolved
          ? 'No result was reported'
          : result !== undefined
            ? 'Success'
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
          <pre className="tool-call__code tool-call__code--scrollable">
            {fullResult ?? boundedResult.head}
            {!showFullResult && boundedResult.truncated && (
              <>
                <span className="tool-call__status-badge tool-call__status-badge--warning">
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
          <strong>Error:</strong>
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
    <OutgoingSessionMessage toolCall={props.toolCall} />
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
function RevealedText({ text }: { text: string }) {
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
