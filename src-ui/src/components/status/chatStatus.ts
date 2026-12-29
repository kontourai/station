import type { ConversationTurnActivity } from '@kontourai/station-contracts/orchestration';
import type { ChatActivityHint } from '../../contexts/active-chats-state';
import type { ChatStreamStatus } from '../../hooks/orchestration/useChatStreamStatus';
import {
  type BackgroundWorkCounts,
  backgroundWorkRunningLabel,
} from '../../utils/background-work-label';
import { retryActivityLabel } from '../../utils/chat-activity';
import { openTurnStartedAtMs } from '../../utils/conversation-activity';
import {
  goneModelText,
  type ModelHold,
  notSentText,
} from '../../utils/model-hold';
import { parseEpochMs } from '../../utils/parseEpochMs';
import { toolNameWordsIfLoaded } from '../../utils/tool-name-words';
import { turnToolsRunning } from '../../utils/turn-tools-running';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { receivedDeliveryLabel } from '../chat/deliveryLabels';
import type { LiveStatusGlyphKind, LiveStatusTone } from './LiveStatusGlyph';

export type ChatStatusKind =
  | 'answer'
  | 'approval'
  | 'blocked'
  | 'held'
  | 'reconnecting'
  | 'catching-up'
  | 'restored'
  | 'resumed'
  | 'waiting'
  | 'stopping'
  | 'sending'
  | 'working';

export interface ChatStatus {
  kind: ChatStatusKind;
  tone: LiveStatusTone;
  glyph: LiveStatusGlyphKind;
  /** What the pill says. Kind-level: the announcement for screen readers. */
  label: string;
  tool?: string;
  /** Why, for a pill with the room to say so. */
  reason?: string;
  /** What a tap is for, said beside the label. */
  verb?: string;
  /** Said to a screen reader in place of a label whose numbers move. */
  announce?: string;
  /** Epoch ms the clock counts from — the OPEN TURN's start, never a phase's. */
  clockFrom?: number;
  /** Pending approvals, shown as a badge when more than one. */
  count?: number;
  pending?: boolean;
  resyncLabel?: string;
  /**
   * Lines shown when the pill is expanded. A line with `since` is followed by
   * the time elapsed since then, kept current while the details are open.
   */
  details: Array<{ text: string; since?: number }>;
  /** What a tap does. */
  action:
    | 'reveal-approval'
    | 'repair'
    | 'resync'
    | 'show-waiting'
    | 'details'
    | undefined;
}

export interface ChatStatusInput {
  /** A history or continuation read failed; cached activity is not current proof. */
  observationUnavailable?: boolean;
  resyncPending?: boolean;
  /** This chat's open approval requests. */
  approvalCount: number;
  inputCount?: number;
  stream?: ChatStreamStatus;
  turnLive: boolean;
  /** A person stopped the turn, and its end isn't on the record yet. */
  stopping?: boolean | 'delayed';
  showRunningTool?: boolean;
  /** Paused for the user with no approval behind it (needs input). */
  waitingOnUser: boolean;
  activity?: ConversationTurnActivity;
  activityHint?: ChatActivityHint;
  /** The witnessed turn start, for a server without an activity record. */
  turnStartedAt?: number;
  /**
   * The chat's running background work by kind, when the chat knows its own
   * engine children. Names the work the way the chat's background strip does;
   * absent, the pill can only give Station's count.
   */
  backgroundWork?: BackgroundWorkCounts;
  /** Messages that wait for a model or a connection, or weren't sent. */
  modelHold?: ModelHold;
  /** This chat's own send is out and its turn has not started yet. */
  sendAwaitingTurnStart?: boolean;
  /** The target Station reports its own catalog is being reconciled. */
  agentsRefreshing?: boolean;
  /** Station's delivery lookup said it has that send (`received`). */
  stationHasSend?: boolean;
  /**
   * The Station keeps running when this app closes (`useStationOutlivesApp`).
   * Only `true` lets the pill say closing the app is safe; `false` says keep
   * it open, exactly as the bubble's received glyph does.
   */
  stationOutlivesApp?: boolean;
}

/** What the pill says for a pending approval; the app-wide pill says the same. */
const CHAT_APPROVAL_LABEL = WORK_STATUS_WORDS.approval;

const STREAM_DETAIL =
  'Live updates are paused; the remote request may still be running.';

/**
 * The one status a chat pane shows: transport recovery, then failed-read
 * recovery, Stop, then approvals, messages held for a model, connection
 * confirmation and turn activity.
 * Cached approvals cannot hide repair while their observation is unverified.
 *
 * Pure; times are carried as epoch starts, never as rendered durations, so
 * the result does not go stale between renders. Every fact comes from the chat's own record or
 * the server's activity record; the pill never estimates progress.
 */
export function deriveChatStatus(
  input: ChatStatusInput,
): ChatStatus | undefined {
  const { stream, activity } = input;
  if (stream?.kind === 'blocked') {
    return {
      kind: 'blocked',
      tone: 'broken',
      glyph: 'attention',
      label: 'Check connection',
      details: [{ text: STREAM_DETAIL }],
      action: 'repair',
    };
  }
  if (stream?.kind === 'reconnecting' || stream?.kind === 'catching-up') {
    return {
      kind: stream.kind,
      tone: 'neutral',
      glyph: 'reconnecting',
      label: stream.kind === 'reconnecting' ? 'Reconnecting' : 'Catching up',
      details: [{ text: STREAM_DETAIL }],
      action: 'details',
    };
  }
  // Auth and reconnect status take priority over failed reads: Resync is
  // offered again once transport recovery has settled.
  if (input.observationUnavailable)
    return {
      kind: 'blocked',
      tone: 'broken',
      glyph: 'attention',
      label: input.resyncPending
        ? 'Resyncing conversation'
        : 'Status unavailable',
      pending: input.resyncPending,
      details: [
        {
          text: 'Station could not verify this conversation. The remote turn may still be running.',
        },
      ],
      action: 'resync',
    };
  if (input.stopping === 'delayed')
    return {
      kind: 'blocked',
      tone: 'broken',
      glyph: 'attention',
      label: 'Reply hasn’t updated',
      resyncLabel: 'Load again',
      details: [],
      action: 'resync',
    };
  if (input.stopping)
    return {
      kind: 'stopping',
      tone: 'neutral',
      glyph: 'working',
      label: 'Stopping…',
      details: [],
      action: undefined,
    };
  if (input.approvalCount > 0) {
    return {
      kind: 'approval',
      tone: 'attention',
      glyph: 'needs-you',
      // The app-wide approval pill's words, so the two read as one request.
      label: CHAT_APPROVAL_LABEL,
      count: input.approvalCount > 1 ? input.approvalCount : undefined,
      details: [],
      action: 'reveal-approval',
    };
  }
  if ((input.inputCount ?? 0) > 0)
    return {
      kind: 'answer',
      tone: 'attention',
      glyph: 'needs-you',
      label: WORK_STATUS_WORDS.question,
      count: input.inputCount! > 1 ? input.inputCount : undefined,
      details: [],
      action: 'reveal-approval',
    };
  // Nothing more is sent until somebody chooses. A turn still running comes
  // first: its messages wait for it anyway.
  if (input.modelHold && !input.turnLive) {
    const { notSent, waiting, model, connection, canChoose } = input.modelHold;
    const held: Omit<ChatStatus, 'label'> = {
      kind: 'held',
      tone: 'attention',
      glyph: 'attention',
      details: [],
      // The list says why, and holds what can be done about it.
      action: 'show-waiting',
    };
    // The one a person has to act on comes first; the list counts both.
    if (notSent)
      return {
        ...held,
        label: notSentText(notSent),
        announce: 'A message wasn’t sent',
      };
    const label = waiting === 1 ? '1 message' : `${waiting} messages`;
    return connection
      ? {
          ...held,
          label: `${label} waiting for ${connection}`,
          announce: `Messages are waiting for ${connection}`,
        }
      : {
          ...held,
          label: `${label} waiting`,
          reason: goneModelText(model ?? 'The model'),
          ...(canChoose ? { verb: 'Choose a model' } : {}),
        };
  }
  if (stream?.kind === 'restored') {
    return {
      kind: 'restored',
      tone: 'active',
      glyph: 'done',
      label: 'Connected',
      details: [],
      action: undefined,
    };
  }
  if (!input.turnLive) {
    const children = activity?.runningChildWork;
    // The chat's own named work wins, as on its background strip, even
    // before Station's count has caught up with it.
    const named =
      input.backgroundWork && backgroundWorkRunningLabel(input.backgroundWork);
    if (!children && !named) return undefined;
    return {
      kind: 'working',
      tone: 'active',
      glyph: 'working',
      label:
        named ||
        (children && children.count > 0
          ? `${children.count} background task${children.count === 1 ? '' : 's'} running`
          : 'Waiting for background reply'),
      clockFrom: parseEpochMs(children?.oldestStartedAt),
      details: [],
      action: undefined,
    };
  }

  const clockFrom = activity
    ? openTurnStartedAtMs(activity)
    : input.turnStartedAt;
  if (input.waitingOnUser) {
    return {
      kind: 'waiting',
      tone: 'attention',
      glyph: 'needs-you',
      label: WORK_STATUS_WORDS.needsYou,
      clockFrom,
      details: [],
      action: undefined,
    };
  }
  // The chat's own send, before the agent has its turn: the message is on
  // its way, not being worked on. Only while no turn is open on the server.
  // Once Station's lookup says it has the send, the pill says what the bubble
  // says: received, and the agent is starting. One kind for both, so the pill
  // eases its width and swaps the word instead of re-entering.
  if (input.sendAwaitingTurnStart && !activity?.openTurn) {
    const received = input.stationHasSend === true;
    return {
      kind: 'sending',
      tone: 'neutral',
      glyph: 'working',
      label: received
        ? 'Starting'
        : input.agentsRefreshing
          ? 'Loading agents'
          : 'Sending',
      details: received
        ? [{ text: receivedDeliveryLabel(input.stationOutlivesApp) }]
        : input.agentsRefreshing
          ? [
              {
                text: "Station is still loading your agents. Sending when they're ready.",
              },
            ]
          : [],
      action: received || input.agentsRefreshing ? 'details' : undefined,
    };
  }
  const details: ChatStatus['details'] = [];
  const running = turnToolsRunning(activity);
  const runningLabel = WORK_STATUS_WORDS.working;
  const runningTool =
    input.showRunningTool && running
      ? activity?.runningTools?.at(-1)
      : undefined;
  const words =
    runningTool && toolNameWordsIfLoaded(runningTool.name, 'running');
  const tool = words && (words.phrase ? words.text : capitalize(words.text));
  let label = running
    ? runningLabel
    : input.activityHint?.kind === 'thinking'
      ? 'Thinking'
      : input.activityHint?.kind === 'compacting'
        ? 'Compacting'
        : input.activityHint?.kind === 'requesting'
          ? 'Preparing'
          : runningLabel;
  if (input.activityHint?.kind === 'retrying') {
    label = 'Retrying';
    details.push({ text: retryActivityLabel(input.activityHint) });
  }
  const silentSince = parseEpochMs(
    activity?.progressSilence?.silentSinceEventAt,
  );
  if (silentSince !== undefined && input.activityHint?.kind !== 'retrying') {
    // The ladder's word for a quiet run, not a second one: the pill says
    // "Quiet" with the clock, and its detail reads exactly like the row,
    // "Quiet · 4m" (the pill appends " · <duration>").
    if (!running) label = 'Quiet';
    details.push({ text: 'Quiet', since: silentSince });
  }
  return {
    kind: 'working',
    tone: 'active',
    glyph: 'working',
    label,
    tool: label === runningLabel ? tool : undefined,
    clockFrom,
    details,
    action: 'details',
  };
}

function capitalize(text: string): string {
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}` : text;
}
