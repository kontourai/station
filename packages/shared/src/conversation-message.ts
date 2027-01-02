import type { McpAppPreviewReference } from '@kontourai/station-contracts/board';
import type { ChatHostImageMap } from '@kontourai/station-contracts/chat-host-images';
import type { ClientOriginSender } from '@kontourai/station-contracts/client-origin';
import type {
  AllowedApprovalDecision,
  InputRequestRecord,
} from '@kontourai/station-contracts/input-request';
import type { RuntimeEventContentRef } from '@kontourai/station-contracts/runtime-event-content';
import type {
  CanonicalRuntimeEvent,
  EngineToolKind,
  FullAccessRefusal,
} from '@kontourai/station-contracts/runtime-events';
import type { TurnProvenanceEnvelope } from '@kontourai/station-contracts/turn-provenance';
import type {
  ToolRequestRuleGrant,
  ToolRequestServerGrant,
  ToolRequestSessionGrant,
} from './tool-request-preview.js';

/**
 * Canonical conversation message shape — the single shared contract every
 * persistence/refresh path produces and the chat UI consumes (internal runtime,
 * ACP bridge, and native-SDK event projection). Lives in station-shared so both
 * the server and the client import the exact same types.
 */
export interface MessagePart {
  type: string;
  text?: string;
  url?: string;
  /**
   * Content-addressed handle for a `file` part whose bytes this read did not
   * carry (station#3374/#3385). Present without `url` when the transcript came
   * through a byte-budgeted read; the client fetches the bytes from
   * `GET /api/attachments/:ref`. Absent on both when retention has reclaimed
   * the blob, which is the honest icon-only chip.
   */
  blobRef?: string;
  mediaType?: string;
  name?: string;
  toolCallId?: string;
  /** Durable terminal tool-result event identity, never a tool-call id. */
  sourceEventId?: string;
  mcpAppPreview?: McpAppPreviewReference;
  toolName?: string;
  /**
   * The engine's own category for the call (ACP `ToolKind`), when it reported
   * one. Carried so a renderer classifies by what the engine said rather than
   * by guessing from `toolName`, which for a nameless ACP call is its human
   * title — often a whole shell command.
   */
  toolKind?: EngineToolKind;
  /** See `ToolStartedEvent.toolTitle` and `toolServerTitle`. */
  toolTitle?: string;
  toolServerTitle?: string;
  purpose?: string;
  /**
   * Strands persistence writer shape; see
   * src-server/runtime/frameworks/strands-message-sync.ts.
   */
  toolInvocation?: {
    toolCallId?: string;
    toolName?: string;
    args?: unknown;
    state?: string;
    result?: unknown;
    isError?: boolean;
  };
  // Tool input; intentionally permissive — providers emit arbitrary argument shapes.
  args?: any;
  state?: string;
  result?: string;
  /** Provider output retained in its original JSON-compatible shape. */
  output?: unknown;
  htmlReply?: import('@kontourai/station-contracts/html-reply').HtmlReplyReference;
  /** A Claude Code Artifact publish's claude.ai page (see `ToolCompletedEvent`). */
  claudeArtifact?: import('@kontourai/station-contracts/claude-artifact').ClaudeArtifactLink;
  error?: string;
  cancelled?: boolean;
  isError?: boolean;
  progressMessage?: string;
  /** A station-control refusal, whole (see `ToolCompletedEvent`). */
  stationControlRefusal?: import('@kontourai/station-contracts/station-control-refusal').StationControlRefusalView;
  appearanceProposal?: import('@kontourai/station-contracts/custom-appearance').CustomAppearanceProposalReference;
  /**
   * On a `model.rerouted` marker line: which turn the engine moved onto
   * another model and how far. Readers use it to stop comparing models
   * across that turn (chat-24). Absent for a subagent's reroute.
   */
  modelReroute?: {
    sessionId: string;
    turnId?: string;
    scope: 'turn' | 'session';
  };
  /** When the call's `tool.started` was created (ISO); a running row's elapsed time. */
  startedAt?: string;
  /** When the call's terminal result was recorded (ISO). */
  completedAt?: string;
  /** Engine output was deliberately narrowed before publication. */
  outputTruncated?: true;
  /**
   * station#3769: set only by `runtime-event-projection.ts` on the text part
   * it writes for a `runtime.error`, so a failure replayed from the durable
   * event window is recognisable as a failure by its SHAPE rather than by the
   * `⚠️` its display text happens to start with. The chat dock's
   * one-failure-one-surface arbitration (`utils/sessionFailure.ts`) reads it
   * to know the transcript is already showing this failure; without it the
   * session-failure banner described the same incident a second time, in a
   * different vocabulary. No other writer sets it.
   */
  runtimeError?: boolean;
  /**
   * #765 A1: the originating `RuntimeErrorEvent.code`, carried alongside
   * `runtimeError` when the durable event had one (e.g.
   * `engine-session-binding-dead`). The live SSE path already translates a
   * coded failure into plain-language copy (`turnHandlers.ts` /
   * `chatErrorTranslation.ts`); without this field the rehydrated projection
   * of the SAME failure could only render the engine's raw prose verbatim.
   * Set only by `runtime-event-projection.ts`, only next to
   * `runtimeError: true`.
   */
  runtimeErrorCode?: string;
  needsApproval?: boolean;
  approvalId?: string;
  /**
   * #2316: the execution session (`threadId`) of the `request.opened` that set
   * `approvalId`. A request id is only meaningful to the adapter session that
   * minted it, so the inline approval card answers through orchestration
   * `respondToRequest` on exactly this thread — never the chat tab's id, which
   * names a conversation, not the child session holding the request. Set only
   * by `runtime-event-projection.ts`, only next to `approvalId`.
   */
  approvalThreadId?: string;
  /**
   * #2316: the `eventId` of that `request.opened`. The card sends it as the
   * respond command's `expectedRequestEventId`, so the server answers only the
   * exact prompt the user saw (and verifies it is still open and answerable).
   * Set only next to `approvalThreadId`.
   */
  approvalEventId?: string;
  /**
   * docs/design/event-content-spill.md: the stored `request.opened` this
   * approval answers, set only when its content (or the bound call's
   * arguments) was stored out of line. A surface must load it whole before
   * it offers Allow.
   */
  approvalContentEvent?: CanonicalRuntimeEvent;
  /**
   * docs/design/event-content-spill.md: a text part that shows a spilled
   * prompt or reply's preview names the reference, so a surface can load
   * the rest on demand.
   */
  spilledText?: { threadId: string; ref: RuntimeEventContentRef };
  /**
   * The thread whose content store holds the references inside this tool
   * part's `args` or `output`, set only when they hold any.
   */
  contentThreadId?: string;
  /**
   * The tool name that `request.opened`'s payload reported, if any — the name
   * an adapter records a session grant under. The session-grant button names
   * THIS, never `toolName`: for a nameless ACP or Codex call `toolName` is
   * display text (the whole command line), and the grant is not for it. Set
   * only next to `approvalThreadId`.
   */
  approvalToolName?: string;
  /**
   * #2915/#2916: what a session answer to that request grants, computed from
   * its payload with `toolRequestSessionGrantFromPayload` — the inline card's
   * session option and label. Set only next to `approvalEventId`.
   */
  approvalSessionGrant?: ToolRequestSessionGrant;
  approvalOnceUnavailable?: true;
  allowedDecisions?: AllowedApprovalDecision[];
  /**
   * Whether that request also offers the server-wide Station browser grant
   * (`toolRequestServerGrantFromPayload`); `'none'` or absent offers nothing.
   */
  approvalServerGrant?: ToolRequestServerGrant;
  /**
   * The command-prefix grant that request also offers
   * (`toolRequestRuleGrantFromPayload`); absent offers nothing.
   */
  approvalRuleGrant?: ToolRequestRuleGrant;
  /**
   * Whether that request also offers the session-wide grant
   * (`toolRequestAllGrantFromPayload`); absent offers nothing.
   */
  approvalAllGrant?: true;
  /**
   * station#3117: `'policy-denied'` is set only from the runtime event's own
   * `policyDenied` marker (see `runtime-event-projection.ts`'s `tool.completed`
   * case) — never inferred from `state === 'error'` alone, so a rehydrated
   * transcript shows the same distinct state a live one does. `'expired'`:
   * the request ran out with nobody deciding.
   */
  approvalStatus?:
    | 'auto-approved'
    | 'user-approved'
    | 'user-denied'
    | 'policy-denied'
    | 'expired';
  /** Who decided, where Station recorded it. */
  approvalDecidedBy?: string;
  /**
   * #3390: the `input-request` part's record of one request that has no
   * tool row to carry it — every form, and an approval bound to no call. It
   * opens on `request.opened` and records its outcome on `request.resolved`.
   */
  inputRequestRecord?: InputRequestRecord;
}

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  parts: MessagePart[];
  metadata?: {
    /** Immutable copied-context receipt; it is not an execution or read grant. */
    forkOrigin?: { eventId: string; digest: string };
    forkSourceMessageId?: string;
    /**
     * A row another Station sent (`conversation-imports`), named as that
     * Station named itself when requesting pairing (the Device name this
     * Station's operator approved). That Station's claim, not a row this
     * Station recorded; every seed and memory copy quotes it.
     */
    importedFrom?: string;
    timestamp?: number;
    /** User input appended inside an already-running provider turn. */
    inputKind?: 'steer';
    /**
     * #3419: set on a user-role row another agent sent (`send_to_session`),
     * from the server's own record of who sent it. Its presence is what makes
     * a row render and read as a message from another agent, never as the
     * person's; `text` is the sender's own words, without the frame the
     * receiving engine was given.
     */
    sender?: ClientOriginSender;
    /** That steer was delivered by cancelling the running step (see `TurnStartedEvent`). */
    steerInterruptedRun?: true;
    /** Why the turn ran without its chat's full access (`TurnStartedEvent`). */
    fullAccessRefused?: FullAccessRefusal;
    steer?: true;
    /**
     * A check-back Station sent (`isStationCheckBackTurn`): sent as the
     * person, written by nobody. Shown as Station's, not the person's.
     */
    stationCheckBack?: true;
    /**
     * Station's continuation after the engine was killed for memory
     * (`isStationMemoryContinuationTurn`). Shown as Station's.
     */
    stationMemoryContinuation?: true;
    /**
     * #4512: Station's own continuation after a restart cut the turn off
     * (`isStationRestartContinuationTurn`). Shown as Station's.
     */
    stationRestartContinuation?: true;
    /**
     * The turn a Continue for an interrupted turn started
     * (`isTurnInterruptedContinuationTurn`), whoever sent it. Its text is
     * Station's fixed prompt, so the row is a note, not a typed message.
     */
    turnInterruptedContinuation?: true;
    /**
     * A delegated Task's brief or an Automation's run (`stationTurnOrigin`):
     * sent by a Station flow, not typed by the person.
     */
    stationOrigin?: 'delegation' | 'automation';
    /**
     * An in-place engine rewind hid this turn from the engine
     * (`ACP_SESSION_REWOUND_CODE`). The row stays; it is shown as rewound.
     */
    rewound?: true;
    /**
     * The interrupted-turn boundary a `[TURN_INTERRUPTED]` banner row reports
     * (`SessionStateChangedEvent.interruptedTurnBoundary.boundaryId`). The
     * chat's Continue keys its send on it.
     */
    interruptedTurnBoundaryId?: string;
    /** Station lost the accepted turn’s outcome. This is not a retry grant. */
    turnObservationLost?: true;
    /** Durable source event for an authored user row, never an optimistic id. */
    sourceEventId?: string;
    /** The model Station requested — NOT a runtime-confirmed observation. See `reportedModel`. */
    model?: string | null;
    modelOptions?: Record<string, string | number | boolean>;
    /**
     * station#1182: the model a runtime independently reported, when its
     * adapter has one (see `effective-model-metadata.ts`). Absent, never
     * defaulted to `model`, when the connected engine reports nothing.
     */
    reportedModel?: string | null;
    /**
     * station#1410: the canonical turn this assistant message projects,
     * carried so a chat row correlates to its turn exactly rather than by
     * position (projected message ids are positional and unstable). Present
     * only when the turn's own events carried a `turnId`.
     */
    turnId?: string;
    /**
     * The execution Session that produced this historical row. This is
     * deliberately row-scoped: a conversation may later span replacement
     * execution Sessions, so consumers must not substitute the active one.
     */
    sessionId?: string;
    /** True only for a terminal successful assistant response. */
    answerEligible?: boolean;
    /**
     * How this row's turn ended, on the turn's last row, when the projection
     * was asked to mark ended turns (`markEndedTurns`). Absent while open.
     */
    turnEnded?: 'completed' | 'aborted';
    /**
     * The abort's `reason`, raw, on a row that ended `aborted` with nothing
     * to draw: the one place that reason survives, since it is not drawn as
     * text in the row.
     */
    turnEndedReason?: string;
    /**
     * Who stopped that row's turn, when Station recorded it: a person's
     * Stop, Station's stall detection, or recovery after Station restarted
     * mid-turn (`recoveryTerminal`). Never inferred from `turnEndedReason`.
     */
    turnStoppedBy?: 'person' | 'stall' | 'restart';
    /**
     * Set on a turn's last row when the turn completed because the engine
     * reached its output limit (`turn.completed` `finishReason:
     * 'max-tokens'`): the reply stops mid-way. Absent for every other ending,
     * including an engine that reports no finish reason.
     */
    turnCutOff?: 'max-tokens';
    /**
     * station#1410: the turn's provenance envelope, re-derived from the
     * durable orchestration event stream on every read. A projection, not a
     * second store — see `packages/contracts/src/turn-provenance.ts`.
     */
    provenance?: TurnProvenanceEnvelope;
    /**
     * chat-host-images: images this turn's reply named by host path, each
     * mapped to the attachment Station stored, or to why it did not. A
     * projection of the turn's `content.host-images` events.
     */
    hostImages?: ChatHostImageMap;
  };
}

export function abortReasonForDisplay(
  reason: string | undefined,
): string | undefined {
  return reason === 'stream_ended_without_finish'
    ? 'The response ended early. Check the work before continuing.'
    : reason;
}

const TURN_INTERRUPTED_CONTINUE_KEY_PREFIX = 'continue-interrupted:';

/**
 * The send key of Continue for one interrupted turn, derived from its
 * boundary so every tap, on any device, names the same turn and the
 * server's turn deduplication admits it once.
 */
export function turnInterruptedContinueClientTurnId(
  boundaryId: string,
): string {
  return `${TURN_INTERRUPTED_CONTINUE_KEY_PREFIX}${boundaryId}`;
}

/**
 * The boundary a Continue send key names, or undefined for any other key:
 * the inverse of `turnInterruptedContinueClientTurnId`.
 */
export function turnInterruptedContinueBoundaryId(
  clientTurnId: string | undefined,
): string | undefined {
  if (!clientTurnId?.startsWith(TURN_INTERRUPTED_CONTINUE_KEY_PREFIX))
    return undefined;
  const boundaryId = clientTurnId.slice(
    TURN_INTERRUPTED_CONTINUE_KEY_PREFIX.length,
  );
  return boundaryId || undefined;
}

/**
 * Whether a turn was started by Continue for an interrupted turn: its send
 * key names the boundary. The prompt is Station's fixed text whether the
 * person pressed Continue or Station continued by itself.
 */
export function isTurnInterruptedContinuationTurn(turn: {
  readonly clientTurnId?: string;
}): boolean {
  return turnInterruptedContinueBoundaryId(turn.clientTurnId) !== undefined;
}

/**
 * #4512: whether a turn is Station's own continuation after a restart: the
 * Continue key, sent by Station rather than by the person (whose Continue
 * is still the person's act).
 */
export function isStationRestartContinuationTurn(turn: {
  readonly clientTurnId?: string;
  readonly clientOrigin?: { readonly actor: { readonly kind: string } };
}): boolean {
  return (
    turn.clientOrigin?.actor.kind === 'internal' &&
    turnInterruptedContinueBoundaryId(turn.clientTurnId) !== undefined
  );
}

/**
 * The part a streamed delta belongs to when another item's text or reasoning
 * was written in between: engines such as OpenCode stream several assistant
 * messages at once (one message's reply text beside the next step's
 * reasoning), so a delta then names an item that is not the tail.
 *
 * Returns the index of the earlier `type` part whose id is `itemId`, only when
 * the run of text/reasoning parts after it was written by OTHER items (an
 * absent id, or the same id on the other type, proves nothing about
 * concurrency and keeps the delta in reading order). A tool or any other part
 * ends the search, so an item resumed across a tool call stays after it.
 * Returns -1 when the delta should follow the normal tail rule.
 */
export function findInterleavedItemPart<P extends { type: string }>(
  parts: readonly P[],
  type: 'text' | 'reasoning',
  itemId: string | undefined,
  itemIdOf: (part: P) => string | undefined,
): number {
  if (!itemId) return -1;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!;
    if (part.type !== 'text' && part.type !== 'reasoning') return -1;
    const id = itemIdOf(part);
    if (id === undefined) return -1;
    if (id === itemId) return part.type === type ? index : -1;
  }
  return -1;
}

/**
 * The `file` parts for the images a `tool.completed` carries. `url` is set
 * only for a legacy/inline read; a normal read has the `blobRef` alone, which
 * the client resolves through the authenticated attachment route.
 */
export function toolResultFileParts(ev: {
  eventId: string;
  toolCallId: string;
  attachments?: readonly {
    name: string;
    mimeType: string;
    dataUrl?: string;
    blobRef?: string;
  }[];
}): MessagePart[] {
  return (ev.attachments ?? []).map((attachment) => ({
    type: 'file',
    url: attachment.dataUrl,
    blobRef: attachment.blobRef,
    mediaType: attachment.mimeType,
    name: attachment.name,
    toolCallId: ev.toolCallId,
    sourceEventId: ev.eventId,
  }));
}
