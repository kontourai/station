import type { ConversationContextBoundaryPolicy } from '@kontourai/station-contracts/conversation-context-boundary';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import { SOMEBODY_ELSES_PART_CODE } from '@kontourai/station-contracts/orchestration';
import { readTaskProposal } from '@kontourai/station-contracts/task-graph';
import {
  isSupportedTurnProvenanceEnvelope,
  type TurnProvenanceEngine,
} from '@kontourai/station-contracts/turn-provenance';
import {
  Fragment,
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import type { AgentData } from '../../contexts/AgentsContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { useModelName } from '../../contexts/ModelNameContext';
import { isReplayThread } from '../../hooks/orchestration/replay/replay-registry';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useMessageDeliveryState } from '../../hooks/useMessageDeliveryState';
import type { ChatMessage } from '../../types';
import {
  type SentCitation,
  sentCitationsToPlainText,
  splitSentCitations,
} from '../../utils/citations';
import type { OwnerAttribution } from '../../utils/ownerAttribution';
import { absoluteTime, messageTime } from '../../utils/relativeTime';
import { describeStationFailure } from '../../utils/stationFailure';
import { compactTextPrefix } from '../../utils/text-display';
import type { OverflowMenuHandle } from '../ActionOverflowMenu';
import { Button } from '../Button';
import { ChatDetailsIntentContext } from '../chat-dock/chatDetailsIntent';
import { useDockDeliveryPort } from '../chat-dock/useDockDeliveryPort';
import {
  AutomationChatHeldContext,
  supportsHostAnswerActions,
  useOptionalConversationConnection,
} from '../conversation/ConversationConnectionContext';
import { ConversationDeliveryNotice } from '../conversation/ConversationDeliveryNotice';
import { FlowGateVerdictCard } from '../flow/FlowGateVerdictCard';
import { FlowRunAttachedMarker } from '../flow/FlowRunAttachedMarker';
import { AgentIcon } from '../icons/AgentIcon';
import { BranchGlyph, CopyGlyph, InboxGlyph, PauseGlyph } from '../icons/Glyph';
import { UserIcon } from '../icons/UserIcon';
import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
import { Skeleton } from '../state';
import { agentAccentStyle } from './agent-message/agentSenderAccent';
import {
  IncomingAgentCause,
  IncomingAgentHeader,
  incomingMessageLabel,
} from './agent-message/IncomingAgentHeader';
import { ConversationContextBoundary } from './ConversationContextBoundary';
import { ConversationHandoffBoundary } from './ConversationHandoffBoundary';
import { FullAccessNote } from './FullAccessNote';
import {
  type ForkTurnSource,
  forkTurnSource,
  type MessageResendRequest,
  type MessageResendSource,
} from './fork-turn-source';
import { HostImagesContext, settledHostImages } from './HostImagesContext';
import { LazyMarkdown } from './LazyMarkdown';
import { MessageActionBar } from './MessageActionBar';
import { MessageDetails } from './MessageDetails';
import { MessageAttribution } from './message-bubble/MessageAttribution';
import { MessageContent } from './message-bubble/MessageContent';
import {
  type DeliveryNotice,
  MessageDeliveryNote,
} from './message-bubble/MessageDeliveryNote';
import { MessageRating } from './message-bubble/MessageRating';
import {
  describeModelOptions,
  resolveTurnEngine,
  resolveTurnEngineId,
  resolveTurnModelIdentity,
  turnCompletedNormally,
} from './message-bubble/utils';
import {
  endedTurnMarker,
  endedTurnStopDetail,
  hasAnswerText,
  stationSentNote,
  useHasVisibleTranscriptContent,
} from './message-bubble/visibleContent';
import { ReplySignature } from './ReplySignature';
import { useSessionRewindAction } from './SessionRewind';
import {
  PendingTaskProposal,
  TaskProposalDetails,
} from './TaskProposalDetails';
import type { ToolApprovalOutcome } from './ToolCallDisplay';
import {
  MarkerDisclosure,
  StationPill,
  TranscriptChangeMarker,
} from './TranscriptChangeMarker';
import { TranscriptMarker, transcriptMarkerLabel } from './TranscriptMarker';
import type { WithheldTurnActions } from './TurnActionsMenu';
import './chat.css';
import '../control-surfaces.css';
import { StatusChip } from '../StatusChip';

// The Task picker owns SDK queries, mutations, dialog primitives, and its own
// styles. Keep that optional interaction out of the first-paint chat bundle;
// completed-answer rows load it only when they can actually render the
// affordance. This follows the existing chat lazy-boundary pattern used for
// markdown and model selection.
const loadConnectedAttachUserInputToTaskButton = () =>
  import('./AttachAnswerToTaskButton').then((module) => ({
    default: module.ConnectedAttachUserInputToTaskButton,
  }));

// The Basis chip mounts on every eligible settled answer, so it loads its
// own small chunk rather than the Task picker's.
const loadConnectedAnswerBasisAffordance = () =>
  import('./ConnectedAnswerBasisAffordance').then((module) => ({
    default: module.ConnectedAnswerBasisAffordance,
  }));

const loadAgentProfile = () =>
  import('../room/AgentProfileTrigger').then(({ AgentProfileTrigger }) => ({
    default: AgentProfileTrigger,
  }));

const loadTaskProposalCard = () =>
  import('./TaskProposalCard').then(({ TaskProposalCard }) => ({
    default: TaskProposalCard,
  }));

const loadTurnActionsMenu = () => import('./TurnActionsMenu');
const loadTurnChanges = () =>
  import('./TurnChanges').then((module) => ({
    default: module.TurnChanges,
  }));
const loadUserMessageActionsMenu = () =>
  import('./TurnActionsMenu').then((module) => ({
    default: module.UserMessageActionsMenu,
  }));
const loadShareAnswerButton = () =>
  import('./ShareAnswerButton').then((module) => ({
    default: module.ShareAnswerButton,
  }));

/**
 * The exact fields a row reads off the active session — not the session.
 *
 * `useDerivedSessions` mints a new `ChatSession` per streamed token by design
 * (the plan panel needs the artifact to advance), so passing the whole object
 * made every mounted row miss `memo` on every token even though none of these
 * eight values had moved. `messages` and `pendingApprovals` are counts here
 * because a row only ever read their lengths, and an array whose identity
 * churns per token would have defeated the memo just as thoroughly.
 */
export interface MessageBubbleSession {
  followUpEnabled?: boolean;
  id: string;
  agentSlug: string;
  /**
   * archive#1424: the session's own threaded
   * agent name (`ChatSession.agentName`, already carries a slug/'Unknown
   * Agent' attribution chain from `deriveSession`) — the attribution strip's
   * fallback when `agents.find` misses (e.g. the agent was deleted after
   * this session started), so the row stays attributable instead of
   * silently dropping the identity text next to a now-orphaned owner chip.
   */
  agentName?: string;
  /** Project scope used to list eligible durable Tasks, when known. */
  projectSlug?: string;
  /** Present once a conversation can span replacement execution Sessions. */
  conversationId?: string;
  /**
   * The server's open-read answer on what this caller may do here; error
   * copy in the bubble picks its hint by it (`chatErrorHintFor`).
   */
  callerAccess?: { continue: boolean; startChat: boolean };
  /**
   * The chat is writable from this window right now (`conversationCanMutate`):
   * resolved, not read-only, not waiting on a busy turn.
   */
  canMutate?: boolean;
  /** `activeSession.messages.length` — the row only needs to know if it is last. */
  messageCount: number;
  isThinking?: boolean;
  /** `activeSession.pendingApprovals.length`; the row renders only the count. */
  pendingApprovalCount?: number;
  /** The host's status pill presents activity and approvals; see
   * `ChatMessageList.statusShownElsewhere`. */
  activityShownElsewhere?: boolean;
  /**
   * The transcript folds a settled assistant row's tool work into one
   * row (`MessageContent`'s `foldWork`). Only a caller that knows which row
   * is still the open turn sets this; without it no row folds.
   */
  foldSettledWork?: boolean;
  /** The open turn's id while a turn is live (`isTurnStreamLive`). */
  liveTurnId?: string;
  /** The live turn renders as the transcript's last row rather than in the
   * streaming shell (`ChatMessageList`'s `suppressStreamingRow`). */
  liveTailRow?: boolean;
}

type MessageContentPart = NonNullable<ChatMessage['contentParts']>[number];

// Hoisted (archive#1424 fix N4) so `agent || FALLBACK_AGENT` doesn't
// allocate a fresh object — and therefore a fresh `<AgentIcon>` element
// identity — on every render. Only feeds the avatar glyph (which needs some
// name for its initials source); the attribution strip below never uses
// this placeholder — see the `agent={agent ?? null}` call further down.
const FALLBACK_AGENT: { name: string } = { name: 'AI' };

/**
 * Which answer an answer's Basis controls belong to, by its opening words or,
 * wordless, its settle time: the chip's accessible name says it after its
 * visible text (`AnswerBasisAffordance`), and so does the chunk-failure Retry.
 */
export function answerBasisLabels(
  text: string,
  settledAt: number,
): { answer: string } {
  const max = 48;
  const words = compactTextPrefix(text, max);
  if (!words) {
    const at = absoluteTime(settledAt);
    return { answer: at ? `the answer at ${at}` : 'this answer' };
  }
  const excerpt =
    words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words;
  return { answer: `the answer “${excerpt}”` };
}

/** A fixed, ordered list of optional slots (never reordered), so its index
 * is a stable key. */
function renderList(items: readonly ReactNode[]) {
  return items.map((item, index) => <Fragment key={index}>{item}</Fragment>);
}

interface MessageBubbleProps {
  msg: ChatMessage;
  idx: number;
  activeSession: MessageBubbleSession;
  followingAnswerCheckpoint?: true;
  showAgentProfiles?: boolean;
  agents: AgentData[];
  chatFontSize: number;
  /** False only for read-only readers; see `ChatMessageList`. */
  showReasoning?: boolean;
  onCopy: (text: string) => void;
  onForkFromTurn?: (source: ForkTurnSource) => void;
  /** The previous row belongs to the same turn (a steer, or the rest of a
   * steered answer): no exchange starts here. */
  continuesTurn?: boolean;
  /** The message before it already said the same about full access. */
  repeatsFullAccessNote?: boolean;
  /** #2216: nearest preceding completed assistant turn, if any. */
  userForkSource?: ForkTurnSource | null;
  onNewChatFromMessage?: (text: string) => void;
  /**
   * #4406: what Edit and resend (on the person's message) or Regenerate (on
   * the answer it produced) sends again, and the fork point that keeps the
   * original. Absent: the row offers neither.
   */
  resendSource?: MessageResendSource | null;
  onResendFromMessage?: (request: MessageResendRequest) => void;
  onToolApproval?: (
    sessionId: string,
    agentSlug: string,
    approvalId: string,
    toolName: string,
    action:
      | 'once'
      | 'trust'
      | 'trust-server'
      | 'trust-rule'
      | 'trust-all'
      | 'deny',
    approvalThreadId?: string,
    approvalEventId?: string,
  ) => Promise<ToolApprovalOutcome>;
  anchorKey?: string;
  /**
   * "via <Station>" row attribution (archive#2585), resolved by callers from
   * the active saved Station. Omitted call sites (e.g. a narrower test render)
   * simply render no Station chip.
   */
  owner?: OwnerAttribution | null;
  /** Display-only human accountability, shown in the expanded provenance. */
  accountableHuman?: string | null;
  /**
   * chat-24: on an engine-switch or fresh-context row, the engine the last
   * recorded turn before it ran on (`transcriptChangeFacts`).
   */
  previousEngine?: TurnProvenanceEngine;
  /** chat-24: on a switch row, how the fresh context before it started. */
  startedFrom?: ConversationContextBoundaryPolicy;
  /** chat-24: the row directly follows a drawn switch or fresh context. */
  afterMarker?: boolean;
}

const NO_SENT_CITATIONS: SentCitation[] = [];
const loadSentCitations = () =>
  import('./SentCitations').then((module) => ({
    default: module.SentCitations,
  }));

function MessageBubbleComponent({
  msg,
  idx,
  activeSession,
  showAgentProfiles,
  agents,
  chatFontSize,
  showReasoning = true,
  onCopy,
  onForkFromTurn,
  continuesTurn = false,
  repeatsFullAccessNote = false,
  userForkSource,
  onNewChatFromMessage,
  resendSource,
  onResendFromMessage,
  onToolApproval,
  anchorKey,
  owner,
  accountableHuman,
  previousEngine,
  startedFrom,
  afterMarker = false,
  followingAnswerCheckpoint,
}: MessageBubbleProps) {
  const modelName = useModelName();
  const isLastMessage = idx === activeSession.messageCount - 1;
  const rowIsLiveTurn =
    (activeSession.liveTurnId !== undefined &&
      msg.turnId === activeSession.liveTurnId) ||
    (activeSession.liveTailRow === true && isLastMessage);
  const rowKey =
    msg.role === 'assistant' && msg.id && msg.sessionId
      ? JSON.stringify([activeSession.id, msg.sessionId, msg.id])
      : undefined;
  // A row that settles on screen keeps its existing Markdown keys.
  const [initialHistoryRowKey] = useState(() =>
    msg.turnEnded && !rowIsLiveTurn ? rowKey : undefined,
  );
  const { developerToolsEnabled } = useDeviceSettings();
  const chatWorkspace = useChatWorkspacePreview().enabled;
  const openChatDetails = useContext(ChatDetailsIntentContext);
  const isMobile = useIsMobile();
  const connection = useOptionalConversationConnection();
  const hostAnswerActions = supportsHostAnswerActions(connection);
  const automationChatHeld = useContext(AutomationChatHeldContext);
  const canExportContent = hostAnswerActions && !automationChatHeld;
  const shareContent =
    canExportContent && msg.provenance !== undefined ? (
      <LazyBoundary
        load={loadShareAnswerButton}
        componentProps={{ provenance: msg.provenance }}
        quiet
      />
    ) : undefined;
  const textContent = typeof msg.content === 'string' ? msg.content : '';
  // The person's own reply that cited passages ends with their block:
  // shown as cards. Another agent's message cannot claim to quote anyone.
  const ownReply = msg.role === 'user' && !msg.sender;
  const { body: sentCitationBody, citations: sentCitations } = useMemo(
    () =>
      ownReply
        ? splitSentCitations(textContent)
        : { body: textContent, citations: NO_SENT_CITATIONS },
    [ownReply, textContent],
  );
  // Copy gives the words with each quote inline, not the model's block.
  // Text on either side of a command, or before the line that says the reply
  // was stopped, is its own paragraph here, so it is one in the copy too.
  const paragraphs = (msg.contentParts ?? []).flatMap((part) =>
    part.type === 'text' && part.content?.trim() ? [part.content.trim()] : [],
  );
  const copyText = sentCitations.length
    ? sentCitationsToPlainText(textContent)
    : msg.role === 'assistant' && paragraphs.length > 1
      ? paragraphs.join('\n\n')
      : textContent;
  // The user's own message until the agent has it (`messageDeliveryState`).
  // Hoisted above the early returns below: hooks run unconditionally.
  const observedDeliveryState = useMessageDeliveryState(activeSession.id, msg);
  const recordDelivery = connection?.record?.deliveryFor?.(msg);
  const deliveryState = recordDelivery
    ? recordDelivery.state
    : observedDeliveryState && observedDeliveryState !== 'unanswered'
      ? observedDeliveryState
      : (msg.deliveryNotice?.state ?? observedDeliveryState);
  const dockDeliveryPort = useDockDeliveryPort(
    activeSession.id,
    msg.clientId ?? '',
    textContent,
    deliveryState,
  );
  const providerAmbiguityRefused =
    msg.deliveryNotice?.code === MODEL_PROVIDER_AMBIGUOUS_CODE;
  const retryBlocked =
    providerAmbiguityRefused || msg.deliveryNotice?.canRetry === false;
  const deliveryPort = retryBlocked
    ? {
        ...(recordDelivery?.port ?? dockDeliveryPort),
        retry: undefined,
        canRetry: false,
        ...(providerAmbiguityRefused ? { edit: undefined } : {}),
      }
    : recordDelivery
      ? recordDelivery.port
      : msg.deliveryNotice && msg.action?.label === 'Retry'
        ? {
            ...dockDeliveryPort,
            retry: async () => {
              await msg.action?.handler();
            },
          }
        : msg.deliveryNotice?.code === SOMEBODY_ELSES_PART_CODE
          ? { ...dockDeliveryPort, canRetry: false }
          : dockDeliveryPort;
  // A right-click on the bubble opens its own ⋯ — the user menu on a user
  // bubble, the answer menu on an answer — with the rows that ⋯ shows. Only on
  // the desktop layout and only for the pointer: a held finger in a message is
  // text selection (and the quote toolbar reads that selection), and the
  // phone has its own Details sheet. A link inside the bubble keeps its own
  // menu (`NativeContextMenuGuard`), and selected text keeps the native one.
  const userMenuHandle = useRef<OverflowMenuHandle>(null);
  const answerMenuHandle = useRef<OverflowMenuHandle>(null);
  const bubbleGesture = useContextMenuGesture({
    enabled: !isMobile,
    touchHold: false,
    onOpen: () =>
      (msg.role === 'user'
        ? userMenuHandle
        : answerMenuHandle
      ).current?.open() ?? false,
  });
  const onBubbleContextMenu = (event: React.MouseEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest('a[href]'))
      return;
    bubbleGesture.onContextMenu(event);
  };
  const undelivered =
    msg.role === 'user' &&
    msg.clientId !== undefined &&
    deliveryState !== undefined &&
    deliveryState !== 'delivered'
      ? deliveryState
      : undefined;
  // Edit of a not-sent message runs from the bubble's ⋯ menu; its result is
  // reported on the bubble's delivery line, where Send now and Discard are.
  const [deliveryNotice, setDeliveryNotice] = useState<DeliveryNotice | null>(
    null,
  );
  const editUnsent =
    undelivered === 'not-sent' && msg.clientId && deliveryPort.edit
      ? () => {
          setDeliveryNotice(null);
          void deliveryPort
            .edit?.()
            .then((text) => {
              if (text) setDeliveryNotice({ text, error: false });
            })
            .catch((error: unknown) =>
              setDeliveryNotice({
                text: describeStationFailure(error).body,
                error: true,
              }),
            );
        }
      : undefined;

  // Hoisted above the flowPart early-return (hooks can't be called
  // conditionally) and stabilized so the memoized MessageContent below
  // doesn't get a fresh closure — and therefore re-renders/re-parses its
  // markdown — every time MessageBubble itself re-renders for an unrelated
  // reason (e.g. a sibling message's isThinking flag flipping).
  const handleContentToolApproval = useCallback(
    (
      part: MessageContentPart,
      action:
        | 'once'
        | 'trust'
        | 'trust-server'
        | 'trust-rule'
        | 'trust-all'
        | 'deny',
    ) => {
      if (!onToolApproval)
        return Promise.reject(new Error('This chat cannot answer requests.'));
      const toolName = part.toolName || part.name;
      if (!part.approvalId || !toolName) {
        return Promise.reject(
          new Error('This request is missing its identity.'),
        );
      }
      return onToolApproval(
        activeSession.id,
        activeSession.agentSlug,
        part.approvalId,
        toolName,
        action,
        part.approvalThreadId,
        part.approvalEventId,
      );
    },
    [onToolApproval, activeSession.id, activeSession.agentSlug],
  );

  // One rule with the streaming row (`visibleContent.ts`): an assistant row
  // with nothing to draw renders no bubble at all, rather than a header over
  // an empty card. Hoisted with the hooks above; read after the special rows.
  const hasVisibleContent = useHasVisibleTranscriptContent(
    msg.contentParts,
    textContent,
    { showReasoning },
  );
  const rewindToHere = useSessionRewindAction(msg);

  const flowPart = msg.contentParts?.find(
    (part) =>
      part.type === 'flow-gate-verdict' || part.type === 'flow-run-attached',
  );
  // A run bound to the session is a fact with nothing to do: one of Station's
  // marker rows, drawn like the others and grouped with them. A gate verdict
  // is a card with its own actions and keeps the flow-event row.
  if (flowPart?.type === 'flow-run-attached' && flowPart.flowRunAttached) {
    return (
      <FlowRunAttachedMarker
        binding={flowPart.flowRunAttached}
        anchorKey={anchorKey}
      />
    );
  }
  if (flowPart) {
    return (
      <div
        className="message-row message-row--flow-event"
        data-chat-message-key={anchorKey}
      >
        {flowPart.type === 'flow-gate-verdict' && flowPart.flowGateVerdict ? (
          <FlowGateVerdictCard
            verdict={flowPart.flowGateVerdict}
            onCopy={onCopy}
          />
        ) : flowPart.flowRunAttached ? (
          <FlowRunAttachedMarker binding={flowPart.flowRunAttached} />
        ) : null}
      </div>
    );
  }

  const handoff = msg.contentParts?.find(
    (part) => part.type === 'conversation-handoff',
  )?.conversationHandoff;
  if (handoff) {
    return (
      <ConversationHandoffBoundary
        handoff={handoff}
        agents={agents}
        previousEngine={previousEngine}
        startedFrom={startedFrom}
      />
    );
  }
  const contextBoundary = msg.contentParts?.find(
    (part) => part.type === 'conversation-context-boundary',
  )?.conversationContextBoundary;
  if (contextBoundary) {
    return (
      <ConversationContextBoundary
        boundary={contextBoundary}
        previousEngine={previousEngine}
      />
    );
  }
  const transcriptMarker = transcriptMarkerLabel(msg.contentParts);
  if (transcriptMarker) {
    return <TranscriptMarker label={transcriptMarker} anchorKey={anchorKey} />;
  }
  // A message Station sent itself (Continue's prompt, a check-back, a
  // continuation) is Station's text, not the person's: one marker with the
  // text behind a disclosure. A Continue this device sent that needs the
  // person (not sent, unconfirmed) keeps its bubble, where Retry and Discard
  // are; a send of Station's own is never the person's to retry.
  const stationNote = stationSentNote(msg);
  if (
    stationNote &&
    (msg.stationCheckBack ||
      msg.stationMemoryContinuation ||
      msg.stationRestartContinuation ||
      !undelivered ||
      undelivered === 'sending' ||
      undelivered === 'received')
  ) {
    return (
      <TranscriptChangeMarker
        kind={stationNote.kind}
        anchorKey={anchorKey}
        pill={<StationPill>{stationNote.label}</StationPill>}
      >
        <MarkerDisclosure summary={stationNote.summary}>
          <LazyMarkdown>{textContent}</LazyMarkdown>
        </MarkerDisclosure>
      </TranscriptChangeMarker>
    );
  }

  // A user row always draws (its bubble carries delivery state even when
  // empty of text); an assistant row only once it has content, or once its
  // turn has ended (its provenance is folded only from a terminal event):
  // a turn that ended with nothing to show still keeps its row, a one-line
  // marker of how it ended, and the row's footer and anchor.
  const endedEmpty =
    msg.role === 'assistant' && !hasVisibleContent
      ? endedTurnMarker(msg)
      : undefined;
  const endedStopDetail = endedEmpty ? endedTurnStopDetail(msg) : undefined;
  if (msg.role === 'assistant' && !hasVisibleContent && !endedEmpty)
    return null;

  const isStreamingMessage = isLastMessage && msg.role === 'assistant';

  const isAssistant = msg.role === 'assistant';
  // #3419: a user-role row another agent sent is that agent's message, never
  // the person's: its own speaker, header and bubble.
  const sender = msg.role === 'user' ? msg.sender : undefined;
  const citationSource: 'answer' | 'message' | undefined = !msg.id
    ? undefined
    : msg.role === 'assistant' &&
        msg.answerEligible &&
        msg.sessionId &&
        msg.turnId
      ? 'answer'
      : msg.role === 'assistant' || msg.role === 'user'
        ? 'message'
        : undefined;
  const providerSender =
    msg.sender?.kind === 'provider' ? msg.sender : undefined;
  const foldWork =
    isAssistant && activeSession.foldSettledWork === true && !rowIsLiveTurn;
  // The meta row's time is the turn's own terminal event time, read from the
  // turn's envelope: `msg.timestamp` can be a client-clock fill-in on some
  // load paths, and a historical row must never state one as its time.
  const envelope =
    isAssistant && isSupportedTurnProvenanceEnvelope(msg.provenance)
      ? msg.provenance
      : undefined;
  const settledAt = envelope ? Date.parse(envelope.observedAt) : Number.NaN;
  const hasTurnFooter =
    msg.role === 'assistant' &&
    (msg.provenance !== undefined || msg.turnId !== undefined);
  // Historical assistant rows own their execution Session identity. In the
  // legacy one-to-one shape only, the active Session is an equivalent
  // fallback; once a conversation id is present, guessing would attach a
  // historical answer to the wrong replacement Session.
  const replaying = isReplayThread(activeSession.id);
  const answerSessionId = replaying
    ? undefined
    : (msg.sessionId ??
      (activeSession.conversationId === undefined
        ? activeSession.id
        : undefined));
  const taskProposal =
    msg.role === 'assistant' &&
    msg.answerEligible === true &&
    msg.turnId &&
    answerSessionId
      ? readTaskProposal(textContent)
      : null;
  // An execution Session is immutable history once it has produced a turn.
  // A conversation can point at another current Session after a handoff, so
  // resolving this row through `activeSession.agentSlug` would relabel old
  // Codex answers as Claude. A one-session legacy transcript may still use
  // its active session because no replacement Session exists in that shape.
  const rowAgentSlug =
    msg.agentSlug ??
    (activeSession.conversationId === undefined
      ? activeSession.agentSlug
      : undefined);
  const exactCurrentSession =
    Boolean(msg.sessionId) && msg.sessionId === activeSession.id;
  const turnForkSource = forkTurnSource(
    msg,
    exactCurrentSession ? { agentSlug: activeSession.agentSlug } : undefined,
  );
  // #4406: an answer still being written has nothing settled to regenerate.
  const regenerate =
    isAssistant && !rowIsLiveTurn && resendSource && onResendFromMessage
      ? () => onResendFromMessage({ ...resendSource, mode: 'regenerate' })
      : undefined;
  /** The rating buttons, with the row's own words where a row has them. */
  const ratingBeside = (words?: ReactNode) =>
    hostAnswerActions &&
    !replaying &&
    isAssistant &&
    textContent &&
    rowAgentSlug ? (
      <MessageRating
        conversationId={activeSession.conversationId ?? activeSession.id}
        messageIndex={idx}
        messagePreview={textContent.slice(0, 200)}
        agentSlug={rowAgentSlug}
        turnId={msg.turnId}
        sessionId={msg.sessionId}
        projectSlug={activeSession.projectSlug}
      >
        {words}
      </MessageRating>
    ) : (
      words
    );
  const registeredRowAgent = rowAgentSlug
    ? agents.find((candidate) => candidate.slug === rowAgentSlug)
    : undefined;
  const resolvedRowAgent =
    (msg.agentDisplayName
      ? { slug: rowAgentSlug, name: msg.agentDisplayName, icon: msg.agentIcon }
      : registeredRowAgent) ??
    (rowAgentSlug
      ? {
          slug: rowAgentSlug,
          // A deleted agent is not a nameless one: the session threaded a
          // real `agentName` at turn time, and it names exactly this slug
          // whenever the row's agent IS the session's agent. Reaching for
          // the slug-derived placeholder first discards a human-readable
          // name in favour of an identifier (archive#1424).
          name:
            rowAgentSlug === activeSession.agentSlug && activeSession.agentName
              ? activeSession.agentName
              : `Deleted Agent “${rowAgentSlug}”`,
        }
      : undefined);
  // #3355: the avatar's engine mark is the engine that ran THIS turn, read
  // from the turn's own envelope (`resolveTurnEngineId`), in every branch
  // above — so a Codex turn draws the Codex mark rather than initials, and a
  // rebound agent cannot relabel history (archive#1424). A row without an
  // envelope keeps whatever the branch already carried.
  const turnEngineId = isAssistant ? resolveTurnEngineId(msg) : undefined;
  const rowAgent =
    resolvedRowAgent && turnEngineId
      ? { ...resolvedRowAgent, engineId: turnEngineId }
      : resolvedRowAgent;
  // An in-place engine rewind hid this turn from the engine; the row stays.
  const rewound = msg.rewound === true;
  const profileScope =
    showAgentProfiles &&
    !sender &&
    isAssistant &&
    !rowIsLiveTurn &&
    !replaying &&
    connection?.requestScope?.isCurrent()
      ? connection.requestScope
      : undefined;
  const avatarContent = sender ? (
    <span className="agent-incoming__avatar" aria-hidden="true">
      <InboxGlyph />
    </span>
  ) : isAssistant ? (
    <AgentIcon agent={rowAgent ?? FALLBACK_AGENT} size={20} />
  ) : (
    <UserIcon size={20} />
  );
  // archive#1424 fix, wired to its authority in archive#1434:
  // `msg` is a COMPLETED, persisted turn, so its engine chip reads only the
  // turn's own provenance envelope (see `resolveTurnEngine`'s doc comment),
  // never `agent`'s current live binding.
  const engine = isAssistant ? resolveTurnEngine(msg) : null;
  // archive#1434: this component composes the row's identity surfaces, so it
  // is the one place that decides where each fact is stated — the strip
  // states the engine, the badge row states the model(s), and the card's
  // collapsed headline stands down for whatever they already said.
  const modelIdentity = resolveTurnModelIdentity(msg, modelName);
  const modelOptionsTitle = describeModelOptions(msg.modelOptions);
  // #2211: the settled row's reasoning moves out of the bubble into the turn
  // overflow menu. The reasoning part is the turn's record of what the model
  // thought, so it stays reachable per-row; the streaming row keeps its
  // inline section (StreamingMessage's renderReasoning path).
  const reasoningPart = msg.contentParts?.find(
    (part) => part.type === 'reasoning' && typeof part.content === 'string',
  );
  const reasoningContent =
    reasoningPart?.content && reasoningPart.content.trim().length > 0
      ? reasoningPart.content
      : undefined;
  // The row names one model: the one that answered, or the one asked for when
  // the engine reported none. When the two differ the transcript says so once,
  // above the first such reply, and the reply's details keep both.
  const modelClaims =
    modelIdentity.source === 'envelope' ? modelIdentity.claims : [];
  const answerModel =
    modelClaims.find((claim) => claim.slot !== 'requested') ?? modelClaims[0];
  // `modelOptions` (effort, thinking, …) describe Station's REQUEST, so the
  // tooltip says whose they are: they cannot read as something the engine
  // reported.
  const answerModelTitle = [
    ...modelClaims.map((claim) => claim.description),
    ...(modelOptionsTitle ? [`Station requested: ${modelOptionsTitle}`] : []),
  ].join(' · ');
  // If session lineage names an Agent that has since been deleted, `rowAgent`
  // preserves its durable id and an identicon seed instead of borrowing the
  // chat's Agent’s name/icon. Only a legacy single-session transcript may
  // use the threaded session display name as its historical fallback.
  const attributionAgentName =
    msg.agentDisplayName ??
    rowAgent?.name ??
    (activeSession.conversationId === undefined
      ? activeSession.agentName
      : undefined);

  // Every copy control on a message is one icon button, named for what it
  // copies; no menu repeats it as text. On a phone it sits inline beside the
  // row's ⋯ trigger (`inlineCopy` below), so none of the desktop sites renders
  // there: one copy per row, never a second one inside the sheet.
  const copyLabel =
    msg.role === 'user' && !sender && !msg.fromPrompt
      ? 'Copy your message'
      : isAssistant
        ? 'Copy answer'
        : 'Copy message';
  const desktopCopy =
    !isMobile && textContent ? (
      <button
        type="button"
        onClick={() => onCopy(copyText)}
        className="message__copy-btn"
        title={copyLabel}
        aria-label={copyLabel}
      >
        <CopyGlyph />
      </button>
    ) : null;
  // Only a rehydrated, durable authored input has the exact identity needed
  // for an explicit Task pin. Optimistic/content-reconciled rows deliberately
  // carry no surrogate action. On desktop it is a row of the bubble's ⋯ menu,
  // like an answer's "Add to Task"; the phone sheet lists it itself.
  const userTaskTarget =
    canExportContent &&
    !replaying &&
    msg.role === 'user' &&
    msg.sourceEventId &&
    msg.sessionId &&
    msg.turnId
      ? {
          sessionId: msg.sessionId,
          eventId: msg.sourceEventId,
          excerpt: textContent,
          projectId: activeSession.projectSlug,
        }
      : undefined;
  const menuTaskTarget =
    isMobile && !chatWorkspace ? undefined : userTaskTarget;
  // Gated on exactly what the menu can list (TurnActionsMenu's
  // UserMessageActionsMenu): a fork needs its handler, so a fork source alone
  // would draw a ⋯ that opens an empty menu.
  // The text actions need text; adding the input to a Task does not (an
  // image-only message is still an input a Task can hold).
  // #4406: a message that did not send is edited or discarded, not re-sent.
  const editAndResend =
    msg.role === 'user' &&
    resendSource &&
    onResendFromMessage &&
    undelivered !== 'not-sent'
      ? () => onResendFromMessage({ ...resendSource, mode: 'edit' })
      : undefined;
  const canRestore = Boolean(
    openChatDetails &&
      !automationChatHeld &&
      !replaying &&
      activeSession.callerAccess?.continue === true &&
      activeSession.canMutate === true &&
      connection?.record?.readOnly !== true &&
      (!connection?.station ||
        (connection.station.isCurrent() &&
          connection.station.capabilities.checkpointRestore.state ===
            'allowed')),
  );
  const restorePoint =
    canRestore &&
    msg.sessionId &&
    msg.turnId &&
    (msg.changedFiles?.status === 'available' || followingAnswerCheckpoint)
      ? { sessionId: msg.sessionId, turnId: msg.turnId, time: msg.timestamp }
      : undefined;
  const userWithheld: WithheldTurnActions | undefined =
    automationChatHeld && msg.role === 'user'
      ? {
          reason: automationChatHeld,
          addToTask: Boolean(
            hostAnswerActions &&
              !replaying &&
              msg.sourceEventId &&
              msg.sessionId &&
              msg.turnId &&
              !(isMobile && !chatWorkspace),
          ),
          editAndResend: Boolean(
            textContent && resendSource && undelivered !== 'not-sent',
          ),
          fork: Boolean(textContent && userForkSource),
        }
      : undefined;
  const textMenuActions = Boolean(
    textContent &&
      ((userForkSource && onForkFromTurn) ||
        onNewChatFromMessage ||
        editAndResend ||
        editUnsent),
  );
  const reviewMessage =
    activeSession.followUpEnabled &&
    canExportContent &&
    !replaying &&
    !sender &&
    !msg.fromPrompt &&
    msg.role === 'user' &&
    !undelivered
      ? textContent
      : undefined;
  const userMessageMenu =
    msg.role === 'user' &&
    (reviewMessage ||
      textMenuActions ||
      restorePoint ||
      (openChatDetails && textContent) ||
      menuTaskTarget ||
      rewindToHere ||
      userWithheld?.addToTask ||
      userWithheld?.editAndResend ||
      userWithheld?.fork) ? (
      <LazyBoundary
        load={loadUserMessageActionsMenu}
        componentProps={{
          forkSource: textContent ? userForkSource : undefined,
          onForkFromTurn: textContent ? onForkFromTurn : undefined,
          onNewChatFromMessage:
            textContent && onNewChatFromMessage
              ? () => onNewChatFromMessage(textContent)
              : undefined,
          onEditAndResend: textContent ? editAndResend : undefined,
          onEditUnsent: textContent ? editUnsent : undefined,
          onRewindToHere: rewindToHere,
          redesigned: Boolean(openChatDetails),
          restorePoint,
          onCopyText:
            openChatDetails && textContent ? () => onCopy(copyText) : undefined,
          reviewMessage,
          taskTarget: menuTaskTarget,
          handleRef: userMenuHandle,
          ...(userWithheld ? { withheld: userWithheld } : {}),
          // The phone already opens a sheet for the row: its actions are
          // listed there, not behind a second ⋯ inside it.
          inline: isMobile && !chatWorkspace,
        }}
        pending={null}
        // In the phone sheet a failed load must not leave an empty sheet
        // behind its ⋯; the desktop corner simply omits the menu.
        unavailable={(action) =>
          isMobile ? (
            <span className="task-picker__status" role="alert">
              Message actions unavailable.{' '}
              <button type="button" onClick={action.onClick}>
                {action.label}
              </button>
            </span>
          ) : null
        }
      />
    ) : null;
  const traceLink =
    hostAnswerActions && developerToolsEnabled && msg.traceId ? (
      <a
        href={`/developer/telemetry?filters=${encodeURIComponent(JSON.stringify({ trace: [msg.traceId] }))}`}
        target="_blank"
        rel="noopener noreferrer"
        className="message__trace"
        title={`Trace: ${msg.traceId}`}
      >
        {msg.traceId.slice(-8)}
      </a>
    ) : null;
  // The phone sheet's Task row (desktop lists it in the ⋯ menu instead).
  const userTaskAction =
    isMobile && userTaskTarget ? (
      <div className="message__task-input-action">
        <LazyBoundary
          load={loadConnectedAttachUserInputToTaskButton}
          componentProps={userTaskTarget}
          pending={
            <span
              className="task-picker__status"
              role="status"
              aria-busy="true"
              aria-label="Task action pending"
            >
              <Skeleton variant="line" />
            </span>
          }
          unavailable={(action) => (
            <span className="task-picker__status" role="alert">
              Task action unavailable.{' '}
              <button type="button" onClick={action.onClick}>
                {action.label}
              </button>
            </span>
          )}
        />
      </div>
    ) : null;
  const metadataControls = (
    <>
      {!hasTurnFooter && traceLink}

      {/* Desktop: the user's bubble carries the same copy icon as an
          answer, sharing its corner with the overflow menu. */}
      {msg.role === 'user' && desktopCopy ? (
        <div className="message__user-actions">
          {desktopCopy}
          {userMessageMenu}
        </div>
      ) : (
        userMessageMenu
      )}
      {msg.role === 'assistant' && !hasTurnFooter && desktopCopy}

      {!hasTurnFooter && ratingBeside()}
    </>
  );
  // The row's identity facts. The phone sheet states them first, above its
  // actions; the desktop bubble keeps its original order (controls, then
  // identity) so nothing there moves.
  const showReplySignature =
    isAssistant &&
    !sender &&
    !rowIsLiveTurn &&
    !(isStreamingMessage && activeSession.isThinking);
  const metadataIdentity = (
    <>
      {isAssistant && (
        <MessageAttribution
          agent={attributionAgentName ? { name: attributionAgentName } : null}
          engine={engine}
          owner={owner}
        />
      )}

      {/* No readable envelope (an earlier message, a flag-off session, a
            payload this build cannot decode): the pre-station#1434 badge,
            unchanged — the row keeps stating the one model fact it holds. */}
      {isAssistant &&
        modelIdentity.source === 'metadata-absent' &&
        msg.model && (
          <div className="message__model-badge" title={modelOptionsTitle}>
            {/* #1536 B5: the shared identity rule. This used to be a
                hardcoded table that answered "Custom" for every model newer
                than Claude 3, so a row running claude-opus-5 with no
                provenance envelope named it "Custom". */}
            {modelName(msg.model)}
          </div>
        )}

      {/* archive#1434: with an envelope on the row, model identity comes
            from it and only from it. */}
      {isAssistant && answerModel && (
        <div className="message__model-claims">
          <span className="message__model-claim" title={answerModelTitle}>
            {/* The space is a real text node, not CSS spacing: a screen
                  reader and a copy-paste both read the DOM text, and
                  "Requestedsonnet-latest" is not what a person sees. */}
            <span className="message__model-claim-label">
              {answerModel.slot === 'requested' ? 'Requested' : 'Model'}
            </span>{' '}
            {answerModel.value}
          </span>
        </div>
      )}
    </>
  );
  // #1536 B3: the same precondition the Basis route applies. A turn whose
  // envelope records an aborted outcome can only ever be answered 404, so it
  // gets no Basis entry; nor does the still-streaming last answer.
  // Every answer's chip reads "Basis"; its accessible name says WHICH answer,
  // by the answer's opening words (or, wordless, its settle time), so a
  // screen reader's list of buttons is not a column of identical "Basis".
  const answerTurnId = msg.turnId;
  const answerReady =
    hostAnswerActions &&
    answerTurnId &&
    answerSessionId &&
    msg.answerEligible === true &&
    (!isLastMessage || !activeSession.isThinking);
  let basisChip: ReactElement | null = null;
  if (
    isAssistant &&
    answerReady &&
    turnCompletedNormally(msg) &&
    hasAnswerText(msg)
  ) {
    const basisLabels = answerBasisLabels(textContent, settledAt);
    basisChip = (
      <LazyBoundary
        load={loadConnectedAnswerBasisAffordance}
        componentProps={{
          projectSlug: activeSession.projectSlug,
          chatStoreId: activeSession.id,
          sessionId: answerSessionId,
          turnId: answerTurnId,
          answerName: basisLabels.answer,
        }}
        pending={null}
        shareAcrossMounts
        // A chunk that failed to load leaves a visible, retryable chip
        // rather than an answer that silently lost its Basis entry.
        unavailable={(action) =>
          !openChatDetails && (
            <button
              type="button"
              className="answer-basis-chip answer-basis-chip--unavailable"
              // Visible text first, then which answer (as the chip itself).
              aria-label={`Basis didn’t load · ${action.label} for ${basisLabels.answer}`}
              onClick={action.onClick}
            >
              Basis didn’t load · {action.label}
            </button>
          )
        }
      />
    );
  }
  // The answer's per-turn rows: the desktop footer's ⋯ menu, or on a phone
  // rows of the answer sheet itself, below its summary (#4404 A40).
  const showSignatureActions = chatWorkspace && showReplySignature;
  const turnWithheld: WithheldTurnActions | undefined =
    automationChatHeld && isAssistant
      ? {
          reason: automationChatHeld,
          addToTask: Boolean(answerReady),
          regenerate: Boolean(!rowIsLiveTurn && resendSource),
          fork: Boolean((!isMobile || showSignatureActions) && turnForkSource),
        }
      : undefined;
  const turnActions = (
    <>
      {(answerReady ||
        (!chatWorkspace &&
          ((turnForkSource && onForkFromTurn) || regenerate)) ||
        turnWithheld?.regenerate ||
        turnWithheld?.fork ||
        showSignatureActions ||
        msg.provenance !== undefined ||
        reasoningContent !== undefined) && (
        <LazyBoundary
          load={loadTurnActionsMenu}
          componentProps={{
            taskTarget:
              canExportContent && answerReady
                ? {
                    sessionId: answerSessionId,
                    followUpMessageId: activeSession.followUpEnabled
                      ? msg.id
                      : undefined,
                    turnId: answerTurnId,
                    excerpt: textContent,
                    projectId: activeSession.projectSlug,
                  }
                : undefined,
            forkSource:
              !isMobile || showSignatureActions ? turnForkSource : undefined,
            onForkFromTurn:
              !isMobile || showSignatureActions ? onForkFromTurn : undefined,
            readAgent: rowAgentSlug,
            readText:
              hostAnswerActions && isAssistant && !rowIsLiveTurn
                ? textContent
                : undefined,
            onRegenerate: regenerate,
            redesigned: Boolean(openChatDetails),
            restorePoint,
            onAboutAnswer:
              openChatDetails && answerReady
                ? (trigger: HTMLElement | undefined) =>
                    openChatDetails(
                      {
                        section: 'work',
                        answer: {
                          sessionId: answerSessionId,
                          turnId: answerTurnId,
                        },
                        answerRecord: { accountableHuman, shareContent },
                      },
                      trigger,
                    )
                : undefined,
            onCopyText:
              openChatDetails && textContent
                ? () => onCopy(copyText)
                : undefined,
            customizeSignature: showSignatureActions,
            ...(turnWithheld ? { withheld: turnWithheld } : {}),
            provenance:
              showSignatureActions || msg.provenance !== undefined
                ? {
                    envelope: msg.provenance,
                    statedInRow: {
                      engine: !chatWorkspace && engine !== null,
                      model:
                        !chatWorkspace &&
                        modelIdentity.source === 'envelope' &&
                        modelIdentity.claims.length > 0,
                    },
                    accountableHuman,
                    shareContent,
                  }
                : undefined,
            reasoning:
              reasoningContent !== undefined
                ? { content: reasoningContent }
                : undefined,
            handleRef: answerMenuHandle,
            // The phone sheet lists the rows itself (#4404 A40).
            inline: isMobile && !chatWorkspace,
          }}
          pending={null}
          unavailable={() => null}
        />
      )}
    </>
  );
  // A settled answer's per-turn actions: the desktop footer row, or the phone
  // sheet's action group.
  const footerActions = (
    <>
      {traceLink}
      {desktopCopy}
      {!isMobile && turnActions}
      {ratingBeside()}
    </>
  );
  // #926 amendment (owner, 2026-10): Basis stays visible at rest, beside
  // the hover-revealed row rather than inside it. It shows at the bar's end
  // (chat.css `order`): the hidden row keeps its space, so a chip drawn
  // before it sat apart from the bubble's edge. It stays first in the DOM so
  // keyboard focus reaches the visible chip before the hidden row.
  const turnFooterBar = (
    <div className="turn-footer__bar">
      {basisChip}
      <div className="turn-footer__actions">{footerActions}</div>
    </div>
  );
  const changedFilesCard = msg.role === 'assistant' && msg.changedFiles && (
    <details className="message__changed-files">
      <summary>
        {msg.changedFiles.status === 'available'
          ? `${msg.changedFiles.files.length} changed ${msg.changedFiles.files.length === 1 ? 'file' : 'files'}`
          : 'Changed files unavailable'}
      </summary>
      {msg.changedFiles.status === 'available' ? (
        msg.changedFiles.files.length > 0 ? (
          <ul>
            {msg.changedFiles.files.map((file) => (
              <li
                key={`${file.status}:${file.previousPath ?? ''}:${file.path}`}
              >
                <span>{file.status}</span>{' '}
                <code>
                  {file.previousPath
                    ? `${file.previousPath} → ${file.path}`
                    : file.path}
                </code>
              </li>
            ))}
          </ul>
        ) : (
          <p>No files changed during this turn.</p>
        )
      ) : (
        <p>
          {msg.changedFiles.reason === 'checkpoint_failed'
            ? 'Station failed to capture a checkpoint for this turn.'
            : msg.changedFiles.reason === 'checkpoint_refused'
              ? "No checkpoint: this repository's git config runs a custom filter or diff program, which Station won't execute."
              : msg.changedFiles.reason === 'checkpoint_pruned'
                ? 'This turn’s checkpoint expired and was pruned.'
                : msg.changedFiles.reason === 'checkpoint_missing'
                  ? 'A checkpoint for this turn is missing.'
                  : msg.changedFiles.reason === 'diff_output_limit_exceeded'
                    ? 'This turn changed too many files to summarize.'
                    : msg.changedFiles.reason === 'repository_changed'
                      ? "This turn spanned more than one repository, so it can't be compared."
                      : 'Couldn’t compare this turn’s checkpoints.'}
        </p>
      )}
      {msg.changedFiles.status === 'available' &&
        msg.turnId &&
        answerSessionId &&
        !replaying && (
          <LazyBoundary
            load={loadTurnChanges}
            quiet
            componentProps={{
              sessionId: answerSessionId,
              turnId: msg.turnId,
              hasChanges: msg.changedFiles.files.length > 0,
              canMutate:
                activeSession.callerAccess?.continue === true &&
                activeSession.canMutate === true &&
                !automationChatHeld,
              redesigned: Boolean(openChatDetails),
            }}
          />
        )}
    </details>
  );
  const metadataAfter = (
    <>
      {changedFilesCard}

      {/* archive#1410: the answer's provenance is the turn's record, now
            opened from the overflow menu (#2211) so the transcript stays
            focused on the answer. A row with no envelope claims nothing
            rather than showing an empty affordance. */}
      {/* archive#2652 redesign: one quiet footer row holds every per-turn
            meta affordance — icon-weight, muted, so the answer above stays
            the loudest thing in the column; provenance and reasoning open
            from the overflow as dialogs (#2211). */}
      {hasTurnFooter && !isMobile && !endedEmpty && !chatWorkspace && (
        <div className="turn-footer">{turnFooterBar}</div>
      )}
    </>
  );

  // The phone sheet's content, as the one list it renders from: its summary
  // row's start (facts, or the user's Task pin) and end (actions), and what
  // follows. A user row whose lists are empty (copy moved inline) gets no ⋯
  // rather than a trigger for an empty sheet.
  const sheetStart =
    msg.role === 'user' ? [userTaskAction] : [metadataIdentity];
  const sheetEnd =
    msg.role === 'user'
      ? [traceLink, userMessageMenu]
      : [metadataControls, hasTurnFooter ? footerActions : null];
  const sheetAfter =
    msg.role === 'user' ? null : (
      <>
        {metadataAfter}
        {hasTurnFooter ? turnActions : null}
      </>
    );
  // Only a user row's slots can all be empty; an answer's always carry its
  // identity and footer fragments, so it keeps its ⋯ as before.
  const sheetHasContent =
    msg.role !== 'user' ||
    [...sheetStart, ...sheetEnd, sheetAfter].some((item) => item !== null);
  const details =
    isMobile && sheetHasContent ? (
      <MessageDetails
        label={
          sender
            ? 'Message actions'
            : msg.role === 'user'
              ? 'Your message actions'
              : 'Answer details and actions'
        }
      >
        {/* Identity left, actions right, on one row when both fit; the
            actions wrap to their own row only when they do not. */}
        <div className="message-details__summary">
          <div className="message-details__lead">{renderList(sheetStart)}</div>
          <div className="message-details__actions">{renderList(sheetEnd)}</div>
        </div>
        {basisChip}
        {sheetAfter}
      </MessageDetails>
    ) : null;
  // Copy is the action a phone reaches for most, so it sits beside the ⋯
  // instead of one sheet deep, for the user's words and the answer alike.
  const inlineCopy =
    isMobile && textContent ? (
      <button
        type="button"
        className="message-details__copy"
        onClick={() => onCopy(copyText)}
        title={copyLabel}
        aria-label={copyLabel}
      >
        <CopyGlyph />
      </button>
    ) : null;
  const plainAnswer = chatWorkspace && isAssistant && !sender;
  // The projection appends a separate italic marker to a partial reply.
  // Show it once in the space already kept for the answer's controls.
  // Keep the original parts for copying and for the other transcript views.
  const finalPart = msg.contentParts?.at(-1);
  const canceled =
    chatWorkspace &&
    showReplySignature &&
    msg.turnEnded === 'aborted' &&
    (msg.contentParts?.length ?? 0) > 1 &&
    finalPart?.type === 'text' &&
    finalPart.content === `_${endedTurnMarker(msg)}_`;
  const visibleParts = canceled
    ? msg.contentParts?.slice(0, -1)
    : msg.contentParts;
  const replySignature = showReplySignature && (
    <ReplySignature
      model={
        !chatWorkspace && !isMobile
          ? undefined
          : answerModel
            ? answerModel.slot === 'requested'
              ? `Requested ${answerModel.value}`
              : answerModel.value
            : modelIdentity.source === 'metadata-absent' && msg.model
              ? modelName(msg.model)
              : undefined
      }
      envelope={envelope}
      customizable={chatWorkspace}
    />
  );
  const time =
    isMobile && Number.isFinite(settledAt)
      ? messageTime(settledAt, Date.now())
      : '';
  const inlineBranch =
    isMobile && isAssistant && turnForkSource && onForkFromTurn ? (
      <Button
        variant="ghost"
        className="message-details__copy"
        aria-label="Branch from this answer"
        title="Branch from this answer"
        onClick={() => onForkFromTurn(turnForkSource)}
      >
        <BranchGlyph />
      </Button>
    ) : null;
  const profileName = msg.agentDisplayName ?? registeredRowAgent?.name;
  const profileAvatar =
    profileScope && msg.agentSlug && activeSession.projectSlug ? (
      <LazyBoundary
        load={loadAgentProfile}
        key={JSON.stringify([
          profileScope.authorityKey,
          activeSession.projectSlug,
          msg.agentSlug,
        ])}
        componentProps={{
          scope: profileScope,
          projectSlug: activeSession.projectSlug,
          agentId: msg.agentSlug,
          name: profileName ?? msg.agentSlug,
          children: avatarContent,
        }}
        pending={avatarContent}
        unavailable={(action) => (
          <Button
            variant="ghost"
            className="message-details__copy"
            aria-label={`${action.label} to load the profile of ${profileName ?? msg.agentSlug}`}
            title={`${action.label} to load the agent profile`}
            onClick={action.onClick}
          >
            {avatarContent}
          </Button>
        )}
        shareAcrossMounts
      />
    ) : null;
  // An answer's copy and ⋯ share one quiet row with the turn's settle time;
  // the user's bubble keeps its controls beside it.
  const mobileDetails = isAssistant ? (
    <div className="message-meta">
      {replySignature}
      <div className="message-meta__controls">
        {profileAvatar}
        {inlineCopy}
        {inlineBranch}
        {details}
        {time && envelope && (
          <time
            className="message-meta__time"
            dateTime={envelope.observedAt}
            title={absoluteTime(settledAt)}
          >
            {time}
          </time>
        )}
      </div>
    </div>
  ) : inlineCopy || details ? (
    <div className="message-actions">
      {inlineCopy}
      {details}
    </div>
  ) : null;
  // 44px per control plus the compact row's 8px gap.
  const userControlCount = (inlineCopy ? 1 : 0) + (details ? 1 : 0);

  // Below the bubble, not in it: these are Station's words, not the sender's.
  const withFullAccessNote = (row: ReactElement) =>
    msg.role === 'user' && msg.fullAccessRefused && !repeatsFullAccessNote ? (
      <div className="message-noted">
        {row}
        <FullAccessNote
          refusal={msg.fullAccessRefused}
          besideAgent={sender !== undefined}
        />
      </div>
    ) : (
      row
    );

  if (isMobile && sender)
    return withFullAccessNote(
      <div
        className="message-row message-row--agent message-row--compact"
        data-surface="message"
        data-message-role="assistant"
        data-chat-message-key={anchorKey}
        data-message-mobile={isMobile}
        style={agentAccentStyle(sender)}
      >
        <IncomingAgentCause sender={sender} origin={msg.stationOrigin}>
          <MessageContent
            contentParts={msg.contentParts}
            textContent={textContent}
            chatFontSize={chatFontSize}
            showReasoning={showReasoning}
            isStreamingMessage={false}
            callerAccess={activeSession.callerAccess}
          />
          {inlineCopy}
          {metadataControls}
          {metadataIdentity}
          {metadataAfter}
        </IncomingAgentCause>
      </div>,
    );

  const personRow = msg.role === 'user' && !sender;
  return withFullAccessNote(
    <div
      className={`message-row ${personRow ? 'message-row--user' : ''}${sender ? ' message-row--agent' : ''}${isMobile ? ' message-row--compact' : ''}${
        // Phone: a thin rule opens every exchange after the first. A steer is
        // more input on the same turn, not a new exchange.
        // A change marker right above already opens it (chat-24).
        isMobile &&
        msg.role === 'user' &&
        idx > 0 &&
        !continuesTurn &&
        !afterMarker
          ? ' message-row--exchange-start'
          : ''
      }${plainAnswer ? ' message-row--workspace-answer' : ''}`}
      // The appearance hook names the surface a theme may paint. An answer's
      // is its row (text and footer). The person's is the bubble below: this
      // row only lays the bubble and its controls out, so a theme that filled
      // it drew an empty slab beside the bubble.
      // Another agent's message arrives as a user turn; it reads as the agent's.
      {...(personRow
        ? {}
        : {
            'data-surface': 'message',
            'data-message-role': sender ? 'assistant' : msg.role,
          })}
      data-chat-message-key={anchorKey}
      data-message-mobile={isMobile}
      // The sender's accent (agentSenderAccent.ts); the avatar and the bubble
      // both read it, so it is set on the row.
      style={sender ? agentAccentStyle(sender) : undefined}
    >
      {!isMobile && !plainAnswer && (
        <div className="message-row__avatar">
          {profileAvatar ?? avatarContent}
        </div>
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the right-click is a pointer shortcut to the bubble's own ⋯, which is the keyboard path to the same menu. */}
      <div
        style={{
          position: 'relative',
          // On a phone only the user's bubble keeps a reserved column for its
          // copy and ⋯ controls; an answer spends the full width on its words
          // and carries them below it (chat.css `.message-row--compact`).
          maxWidth: isMobile
            ? msg.role === 'user' && !sender && userControlCount > 0
              ? `calc(100% - ${8 + 44 * userControlCount}px)`
              : undefined
            : msg.role === 'assistant' && !sender
              ? undefined
              : '70%',
        }}
        onContextMenu={onBubbleContextMenu}
        // Only to learn whether a finger is down: its long-press is text
        // selection, not the menu.
        onPointerDown={bubbleGesture.onPointerDown}
        onPointerUp={bubbleGesture.onPointerUp}
        onPointerCancel={bubbleGesture.onPointerCancel}
        // The message a nested citable region (a tool's output) belongs to.
        data-citation-scope={msg.id}
        data-citation-scope-session={
          msg.id ? (msg.sessionId ?? activeSession.id) : undefined
        }
        data-citation-scope-turn={msg.id ? msg.turnId : undefined}
        className={`message ${sender ? 'agent-incoming' : msg.role}${msg.role === 'user' && msg.fromPrompt ? ' message--from-prompt' : ''}${rewound ? ' message--rewound' : ''}${
          // Outlined, not filled, until the agent has the message.
          undelivered
            ? ` message--undelivered message--delivery-${undelivered}`
            : ''
        }`}
        {...(sender
          ? {
              role: 'group' as const,
              'aria-label': incomingMessageLabel(sender, msg.stationOrigin),
              'data-agent-sender-session': sender.sessionId,
            }
          : {})}
        {...(personRow
          ? { 'data-surface': 'message', 'data-message-role': 'user' }
          : {})}
      >
        {providerSender &&
          (isMobile ? (
            <IncomingAgentCause sender={providerSender} />
          ) : (
            <IncomingAgentHeader sender={providerSender} />
          ))}
        {sender && !isMobile && (
          <IncomingAgentHeader sender={sender} origin={msg.stationOrigin} />
        )}
        {!isMobile && !chatWorkspace && metadataControls}
        {!isMobile && !plainAnswer && metadataIdentity}
        {rewound ? (
          <div className="message__rewound-badge">
            <StatusChip tone="neutral">Rewound</StatusChip>
          </div>
        ) : null}
        <div
          // Citable text: a finished answer, or (with the Citations preview)
          // any other message with a durable id. See citation-selection.
          data-citation-source={citationSource}
          data-citation-message={citationSource ? msg.id : undefined}
          data-citation-session={
            citationSource ? (msg.sessionId ?? activeSession.id) : undefined
          }
          data-citation-turn={citationSource ? msg.turnId : undefined}
        >
          {endedEmpty ? (
            // One line for No reply and Stopped alike: the footer's actions
            // sit at its end instead of in a footer row of their own.
            <div className="message__turn-outcome">
              <p className="message__turn-outcome-label">
                {endedEmpty}
                {endedStopDetail ? (
                  <span
                    className="message__turn-outcome-detail"
                    title={endedStopDetail.title}
                  >
                    {endedStopDetail.text}
                  </span>
                ) : null}
              </p>
              {hasTurnFooter && !isMobile && !chatWorkspace
                ? turnFooterBar
                : null}
            </div>
          ) : null}
          {msg.role === 'user' && msg.steer && (
            <span className="chat-steer-mark">Steer</span>
          )}
          <HostImagesContext.Provider value={settledHostImages(msg.hostImages)}>
            <MessageContent
              sessionId={answerSessionId}
              contentParts={
                sentCitations.length
                  ? visibleParts?.map((part) =>
                      part.type === 'text' && part.content
                        ? {
                            ...part,
                            content: splitSentCitations(part.content).body,
                          }
                        : part,
                    )
                  : taskProposal
                    ? visibleParts?.map((part) =>
                        part.type === 'text'
                          ? {
                              ...part,
                              content: part.content?.replace(
                                /```station-task-proposal\s*\n[\s\S]*?\n```/g,
                                '',
                              ),
                            }
                          : part,
                      )
                    : visibleParts
              }
              messageKey={anchorKey}
              pagedHistoryRowKey={
                rowKey === initialHistoryRowKey
                  ? initialHistoryRowKey
                  : undefined
              }
              textContent={
                sentCitations.length
                  ? sentCitationBody
                  : taskProposal
                    ? textContent.replace(
                        /```station-task-proposal\s*\n[\s\S]*?\n```/g,
                        '',
                      )
                    : textContent
              }
              chatFontSize={chatFontSize}
              showReasoning={showReasoning}
              isStreamingMessage={isStreamingMessage}
              callerAccess={activeSession.callerAccess}
              foldWork={foldWork}
              onToolApproval={
                onToolApproval ? handleContentToolApproval : undefined
              }
            />
          </HostImagesContext.Provider>
          {sentCitations.length > 0 && (
            <LazyBoundary
              load={loadSentCitations}
              shareAcrossMounts
              componentProps={{ citations: sentCitations }}
              surface={{ id: 'quotes', label: 'the quotes' }}
              pending={null}
            />
          )}
          {taskProposal &&
            msg.turnId &&
            answerSessionId &&
            (canExportContent ? (
              <LazyBoundary
                key={JSON.stringify([answerSessionId, msg.turnId])}
                load={loadTaskProposalCard}
                shareAcrossMounts
                componentProps={{
                  proposal: taskProposal,
                  sessionId: answerSessionId,
                  conversationId: activeSession.conversationId,
                  turnId: msg.turnId,
                  projectId: activeSession.projectSlug,
                }}
                pending={
                  <PendingTaskProposal
                    proposal={taskProposal}
                    sessionId={answerSessionId}
                    turnId={msg.turnId}
                  />
                }
                unavailable={(action) => (
                  <>
                    <TaskProposalDetails proposal={taskProposal} />
                    <LazyBoundaryError
                      surface={{ id: 'task-proposal', label: 'Task proposal' }}
                      action={action}
                    />
                  </>
                )}
              />
            ) : (
              <section className="task-proposal" aria-label="Task proposal">
                <span className="task-proposal__eyebrow">
                  Task proposal · Read only
                </span>
                <TaskProposalDetails proposal={taskProposal} />
                <p className="task-proposal__note">
                  {automationChatHeld ? (
                    automationChatHeld
                  ) : connection?.record ||
                    !connection?.station?.stationName ? (
                    'Open the original chat to create this Task.'
                  ) : (
                    <>
                      Open this chat on{' '}
                      <strong>{connection.station.stationName}</strong> to
                      create this Task.
                    </>
                  )}
                </p>
              </section>
            ))}
        </div>
        {msg.role === 'assistant' && msg.turnCutOff === 'max-tokens' ? (
          // The engine stopped at its output limit, so the reply above ends
          // mid-way even though the turn completed.
          <p className="message__cut-off-note" role="note">
            This reply was cut off at the model’s output limit.
          </p>
        ) : null}
        {msg.role === 'user' && msg.steerInterruptedRun && (
          <div className="message__steer-note">
            Sent by stopping the step that was running
          </div>
        )}
        {/* Delivered is passed too: a note that showed an undelivered state
            fades its glyph out rather than vanishing (it renders nothing for
            a message that was already delivered when it mounted). */}
        {msg.role === 'user' && msg.clientId && deliveryState ? (
          <MessageDeliveryNote
            port={deliveryPort}
            state={deliveryState}
            notice={deliveryNotice}
          />
        ) : null}
        {msg.role === 'user' &&
        msg.deliveryNotice &&
        deliveryState === msg.deliveryNotice.state ? (
          <ConversationDeliveryNotice
            notice={msg.deliveryNotice}
            environmentId={
              msg.deliveryNotice.environmentId ??
              connection?.station?.environmentId
            }
          />
        ) : null}

        {isMobile
          ? chatWorkspace && showReplySignature && changedFilesCard
          : metadataAfter}
        {msg.role === 'assistant' && isLastMessage && (
          <>
            {/* Paused on a decision is not working: the typing dots beside
                "Awaiting tool approval" told two stories at once. */}
            {activeSession.isThinking &&
              textContent &&
              !activeSession.activityShownElsewhere &&
              (activeSession.pendingApprovalCount ?? 0) === 0 && (
                <div className="message__thinking">
                  <span className="loading-dots">
                    <span style={{ animationDelay: '0s' }}>●</span>
                    <span style={{ animationDelay: '0.2s' }}>●</span>
                    <span style={{ animationDelay: '0.4s' }}>●</span>
                  </span>
                </div>
              )}
            {!activeSession.activityShownElsewhere &&
              activeSession.pendingApprovalCount !== undefined &&
              activeSession.pendingApprovalCount > 0 && (
                <div className="message__pending-approval">
                  <span>
                    <PauseGlyph />
                  </span>
                  <span>
                    Awaiting tool approval ({activeSession.pendingApprovalCount}
                    )
                  </span>
                </div>
              )}
          </>
        )}
        {!chatWorkspace && !isMobile && replySignature}
      </div>
      {rowIsLiveTurn &&
        ((plainAnswer && isLastMessage) || (chatWorkspace && personRow)) && (
          <div className="message-action-space" aria-hidden="true" />
        )}
      {chatWorkspace &&
      (showReplySignature ||
        (msg.role === 'user' && !sender && !rowIsLiveTurn)) ? (
        <MessageActionBar
          copy={
            textContent
              ? { label: copyLabel, onSelect: () => onCopy(textContent) }
              : undefined
          }
          fork={
            !openChatDetails && !isAssistant && turnForkSource && onForkFromTurn
              ? () => onForkFromTurn(turnForkSource)
              : undefined
          }
        >
          {canceled && (
            <span className="message__turn-outcome-label">
              {endedTurnMarker(msg)}
            </span>
          )}
          {profileAvatar}
          {msg.role === 'user' ? userMessageMenu : turnActions}
          {ratingBeside(replySignature)}
        </MessageActionBar>
      ) : (
        isMobile && !chatWorkspace && mobileDetails
      )}
    </div>,
  );
}

export const MessageBubble = memo(MessageBubbleComponent);
