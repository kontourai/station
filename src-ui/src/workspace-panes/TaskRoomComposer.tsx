import { CHAT_ATTACHMENT_MAX_COUNT } from '@kontourai/station-contracts/chat-attachment';
import type { TaskRoomAttachment } from '@kontourai/station-contracts/project-task-room';
import type { TaskStatus } from '@kontourai/station-contracts/task-graph';
import type {
  TaskRoomContextSnapshot,
  TaskRoomFolderHolder,
  TaskRoomWorkInput,
  TaskRoomWorkOutcome,
} from '@kontourai/station-contracts/task-room-work';
import { useUpdateTaskStatusMutation } from '@kontourai/station-sdk';
import {
  TaskRoomWorkNotSentError,
  useAppendProjectTaskRoomHumanMessageMutation,
  useSubmitTaskRoomAgentRequestMutation,
  useTaskRoomAgentOptionsQuery,
  useTaskRoomAgentRequestsQuery,
} from '@kontourai/station-sdk/project-task-rooms';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { applyReturnFocus } from '@kontourai/station-shared/return-focus';
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/Button';
import { IconButton } from '../components/IconButton';
import {
  CloseGlyph,
  DocumentGlyph,
  InfoGlyph,
  WarningGlyph,
} from '../components/icons/Glyph';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { RoomComposer } from '../components/room/RoomComposer';
import {
  type RoomMentionCandidate,
  RoomMentionPicker,
  useRoomMention,
} from '../components/room/RoomMentionPicker';
import { useWritingOn } from '../components/room/useWritingOn';
import { SkeletonBlock } from '../components/state';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  isPlainLeftClick,
  useNavigationOptional,
} from '../contexts/NavigationContext';
import { openChatsStore } from '../contexts/open-chats-store';
import { useIsMobile } from '../hooks/useIsMobile';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { useTaskRoomAttachments } from '../hooks/useTaskRoomAttachments';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { describeStationFailure } from '../utils/stationFailure';
import { useConfirmTerminalStatus } from '../views/task-workspace/useConfirmTerminalStatus';
import { useProjectTaskRoomContext } from './ProjectTaskRoomContext';
import { TaskRoomBriefPreview } from './TaskRoomBriefPreview';
import {
  readTaskRoomDraft,
  removeTaskRoomDraft,
  saveTaskRoomDraft,
  type TaskRoomDraftRecovery,
} from './task-room-draft-recovery';
import {
  keepRefusal,
  pageIsClosing,
  type RequestSending,
  startSending,
  stopped,
  stoppedByPerson,
  stopSending as stopSendingRequest,
  TOO_LATE,
  within,
} from './task-room-request-sending';
import { pause, untilAnswered } from './until-answered';
import { READING_MS, useSavedRequest } from './useSavedRequest';
import './TaskRoomComposer.css';

const TaskTeamInvitation = lazy(() => import('./TaskTeamInvitation'));

const TaskReferenceMenu = lazy(
  () => import('../components/task-references/TaskReferenceMenu'),
);

export interface TaskAgentIntent {
  kind: 'invite' | 'assign';
  id: string;
  name: string;
}

/** What a recorded saved request means for retrying it, in the user's words. */
type AgentRequestRefusal = Extract<TaskRoomWorkOutcome, { kind: 'refused' }>;

/** Refusals that surely left the agent untouched, so the text can go again. */
function wasNotSent({ reason }: AgentRequestRefusal): boolean {
  return reason !== 'access' && reason !== 'conflict';
}

/** What an answer says about a request known not to have been sent. */
function refusalOf(outcome: TaskRoomWorkOutcome) {
  if (outcome.kind === 'recorded')
    return outcome.record.state === 'refused'
      ? ({ kind: 'refused', reason: 'not-started' } as const)
      : undefined;
  return outcome.kind === 'refused' && wasNotSent(outcome)
    ? outcome
    : undefined;
}

/** The page was left before the request went out; Station never had it. */
const PAGE_LEFT = { reason: 'page-left' } as const;
/** The same, with files that went with the page. */
const PAGE_LEFT_FILES = { reason: 'page-left-files' } as const;
/** Station cannot rule out that the agent got it. */
const UNCLEAR = { reason: 'unclear' } as const;
/** Station did not answer what Send has to know first. */
const NO_ANSWER = { reason: 'no-answer' } as const;
type NotSent =
  | AgentRequestRefusal
  | typeof PAGE_LEFT
  | typeof PAGE_LEFT_FILES
  | typeof UNCLEAR
  | typeof NO_ANSWER;

/** Leads to the Task or chat whose agent has the folder. */
function FolderHolderLink({ place }: { place: TaskRoomFolderHolder['place'] }) {
  const navigation = useNavigationOptional();
  if (place.kind === 'chat')
    return (
      <button
        type="button"
        className="inline-link"
        onClick={() => void openChatsStore.openConversation(place.sessionId)}
      >
        {place.title ?? 'its chat'}
      </button>
    );
  const href = `/tasks/${encodeURIComponent(place.id)}`;
  return (
    <a
      className="inline-link"
      href={href}
      onClick={(event) => {
        if (!navigation || !isPlainLeftClick(event)) return;
        event.preventDefault();
        navigation.navigate(href);
      }}
    >
      {place.title}
    </a>
  );
}

function AgentRequestNotSent({ refusal }: { refusal: NotSent }) {
  switch (refusal.reason) {
    case 'folder-busy': {
      const { holder, canStartAnyway } = refusal;
      const who =
        holder?.name ?? (holder?.waitsFor ? 'An agent' : 'Another agent');
      return (
        <>
          {who}{' '}
          {holder?.waitsFor
            ? `is waiting for ${holder.yours ? 'your' : holder.waitsFor === 'approval' ? 'a' : 'an'} ${holder.waitsFor === 'approval' ? 'yes' : 'answer'} and keeps this Project’s folder`
            : 'is working in this Project’s folder'}
          {holder && (
            <>
              : <FolderHolderLink place={holder.place} />
            </>
          )}
          . Nothing was sent.
          {canStartAnyway && ' If you start now, both change the same files.'}
        </>
      );
    }
    case 'own-copy':
      return 'An agent asked in a Task can’t work in its own copy of the folder yet. Nothing was sent, so start a chat in the Project instead.';
    case 'capacity':
      return 'This Task is full of agent requests, so nothing was sent. Reply in an agent’s thread, or ask in another Task.';
    case 'context':
      return 'The Task brief changed, so nothing was sent. Refresh the brief, then send again.';
    case 'page-left':
      return 'This wasn’t sent when you left. Send it now?';
    case 'page-left-files':
      return 'This wasn’t sent when you left. Choose your files again, then send it.';
    case 'no-answer':
      return 'Station didn’t answer, so nothing was sent. You can send again.';
    case 'unclear':
      return 'It isn’t clear whether the agent got your request. Look in the chat before you ask again.';
    default:
      return 'The agent couldn’t be started, so nothing was sent. You can send again.';
  }
}

function startsWithSelectedPerson(value: string, person?: string) {
  if (person === undefined) return false;
  const text = value.trimStart();
  const mention = `@${person}`;
  return (
    text.startsWith(mention) && /^(?:\s|$)/.test(text.slice(mention.length))
  );
}

/** The ready Agents a text typed by hand (`@name …`) could mean. */
function agentsNamedBy<T extends { id: string; name: string; ready: boolean }>(
  value: string,
  targets: readonly T[] = [],
) {
  const typed = /^@([^\s]+)\s+([\s\S]*)$/.exec(value.trimStart());
  if (!typed) return undefined;
  const name = typed[1].toLowerCase();
  return {
    prompt: typed[2],
    agents: targets.filter(
      (target) =>
        target.ready &&
        (target.id.toLowerCase() === name ||
          target.name.toLowerCase() === name),
    ),
  };
}

/** What to say when Station answered that it did not take the message in. */
function plainRefusal(error: unknown) {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  if (typeof status !== 'number' || status < 400 || status >= 500)
    return undefined;
  switch (status) {
    case 401:
    case 403:
      return 'You can’t write in this Task right now. Your message is back in the box.';
    case 404:
      return 'Station can’t find this Task any more. Your message is back in the box.';
    case 408:
      return undefined;
    case 413:
      return 'This Task’s chat has no room for this message. It’s back in the box.';
    default:
      return 'Station didn’t take this message. It’s back in the box.';
  }
}

const NO_ANSWER_SHOWS_AFTER_MS = 6_000;
/** Station looks a request up by itself, mostly at once. */
const OPEN_REQUEST_SHOWS_AFTER_MS = 1_000;
/** The Task room takes no longer text (`project-task-rooms.ts`). */
const MESSAGE_MAX_CHARS = 16 * 1024;
/** An Agent request takes no longer text (`task-room-work-module.ts`). */
const REQUEST_MAX_CHARS = 12_000;

/** What the box says while it does not know whether Station got it. */
function doubt({
  asked,
  trying,
  waiting,
  starting,
}: {
  asked: boolean;
  trying: boolean;
  waiting: boolean;
  starting: boolean;
}) {
  if (starting)
    return 'The agent is still being started. Station looks again by itself.';
  if (!trying)
    return asked
      ? 'Station hasn’t confirmed this request, so the agent may not have it. Sending it again can’t start it twice.'
      : 'Station hasn’t confirmed this message, so it may not have been sent. Sending it again can’t post it twice.';
  if (waiting)
    return asked
      ? 'Station isn’t answering yet. It keeps trying to send your request; what you wrote after it follows.'
      : 'Station isn’t answering yet. It keeps trying to send your message; the later ones follow.';
  return asked
    ? 'Station isn’t answering yet. It keeps trying to send your request.'
    : 'Station isn’t answering yet. It keeps trying to send your message.';
}

/** Something for the person stands out; what Station does by itself is calm. */
const sendNoticeClass = (forThePerson: boolean) =>
  `task-room-send-notice${forThePerson ? ' task-room-send-notice--warning' : ''}`;

const requestIn = (saved?: TaskRoomDraftRecovery) =>
  saved?.unconfirmed?.operationId ?? saved?.request?.operationId;

/** Ends what a page that was left still prepares, waits with or sends. */
function stopLeftPage(saved?: TaskRoomDraftRecovery) {
  const operationId = requestIn(saved);
  if (operationId) stopSendingRequest(operationId);
}

/**
 * Discards the copy this box knows, whatever became of that request since. A
 * copy that another view of the Task saved instead is kept and returned.
 */
function discardSaved(owner: string, known?: TaskRoomDraftRecovery) {
  const now = readTaskRoomDraft(owner);
  const request = requestIn(now);
  if (
    now &&
    JSON.stringify(now) !== JSON.stringify(known) &&
    (!request || request !== requestIn(known))
  )
    return now;
  removeTaskRoomDraft(owner, now);
  return undefined;
}

function recoveryAt(owner?: string) {
  try {
    return {
      owner,
      saved: owner ? readTaskRoomDraft(owner) : undefined,
      error: false,
    };
  } catch {
    return { owner, saved: undefined, error: true };
  }
}

export function TaskRoomComposer({
  taskId,
  taskCreatedAt,
  projectSlug,
  writable,
  readable,
  agentIntent,
  onAgentIntentHandled,
}: {
  taskId: string;
  taskCreatedAt: string;
  projectSlug: string;
  writable: boolean;
  readable: boolean;
  /** An Agent profile asked to invite or address its Agent here. */
  agentIntent?: TaskAgentIntent;
  onAgentIntentHandled?(): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const compact = useIsMobile();
  const statusMutation = useUpdateTaskStatusMutation();
  const terminal = useConfirmTerminalStatus();
  const recoveryOwner = scope?.draftRecoveryKey
    ? JSON.stringify([
        scope.apiBase,
        scope.draftRecoveryKey,
        projectSlug,
        taskId,
        taskCreatedAt,
      ])
    : undefined;
  const [recovery, setRecovery] = useState(() => recoveryAt(recoveryOwner));
  const recoveryBaseline = useRef({
    owner: recovery.owner,
    saved: recovery.saved,
  });
  const persistRecovery = (saved: TaskRoomDraftRecovery) => {
    if (recoveryBaseline.current.owner !== saved.owner)
      throw new Error('Draft owner changed');
    recoveryBaseline.current = {
      owner: saved.owner,
      saved: saveTaskRoomDraft(saved, recoveryBaseline.current.saved),
    };
  };
  const [recoveryError, setRecoveryError] = useState(false);
  const [showDiscardRecovery, setShowDiscardRecovery] = useState(false);
  /** The agent request that is being sent, from the press on Send. */
  const sendingNow = useRef<RequestSending>(undefined);
  /** The number of this text's request, kept until Station has answered it. */
  const [number, setNumber] = useState<TaskRoomDraftRecovery['request']>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const room = useProjectTaskRoomContext(taskId);
  const options = useTaskRoomAgentOptionsQuery(projectSlug, scope, writable);
  const requests = useTaskRoomAgentRequestsQuery(
    taskId,
    taskCreatedAt,
    scope,
    readable,
  );
  const request = useSubmitTaskRoomAgentRequestMutation(
    taskId,
    taskCreatedAt,
    projectSlug,
    scope,
    () => sendingNow.current?.stop.signal,
  );
  const message = useAppendProjectTaskRoomHumanMessageMutation(taskId, {
    requestScope: scope,
    taskCreatedAt,
  });
  const [draft, setDraft] = useState('');
  const flags = useSurfaceVisibilityFlags();
  const [recipient, setRecipient] = useState<{ id: string; name: string }>();
  const [leadingPerson, setLeadingPerson] = useState<string>();
  const [composing, setComposing] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<TaskRoomWorkInput>();
  const [unconfirmedMessage, setUnconfirmedMessage] = useState<{
    proposalId: string;
    text: string;
    occurredAt: string;
    attachments?: TaskRoomAttachment[];
  }>();
  const [notice, setNotice] = useState('');
  const [notSent, setNotSent] = useState<NotSent>();
  /** An earlier try of this request is still starting its agent. */
  const [stillStarting, setStillStarting] = useState(false);
  /** Uploaded files of a request that was not sent, for the next one. */
  const [keptFiles, setKeptFiles] = useState<TaskRoomAttachment[]>();
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [preparing, setPreparing] = useState(false);
  const [noAnswerYet, setNoAnswerYet] = useState(false);
  const stopSending = useRef<AbortController>(undefined);
  useEffect(
    () => () => {
      // A request that has yet to go out still does; nothing is tried twice.
      if (!sendingNow.current) stopSending.current?.abort();
    },
    [],
  );
  const sendInFlight = useRef(false);
  const [includeBrief, setIncludeBrief] = useState(true);
  const [reviewedBriefDigest, setReviewedBriefDigest] = useState<string>();
  const [preview, setPreview] = useState<TaskRoomContextSnapshot>();
  const [checkingBrief, setCheckingBrief] = useState(false);
  const briefSelection = useRef(0);
  const [draftOwner, setDraftOwner] = useState<string>();
  const owner = JSON.stringify([
    scope?.apiBase,
    scope?.authorityKey,
    projectSlug,
    taskId,
    taskCreatedAt,
  ]);
  const attachments = useTaskRoomAttachments(taskId, taskCreatedAt, scope, () =>
    setDraftOwner(owner),
  );
  const clearFiles = () => {
    attachments.clear();
    setKeptFiles(undefined);
  };
  const currentOwner = useRef(owner);
  const ownerGeneration = useRef(0);
  const connectionChanged = draftOwner !== undefined && draftOwner !== owner;
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [returnToMessage, setReturnToMessage] = useState<{
    element: HTMLTextAreaElement;
    owner: string;
    generation: number;
    isCurrent: () => boolean;
    cancelled: boolean;
  }>();
  const focusReturnAttempt = useRef<typeof returnToMessage>(undefined);
  useLayoutEffect(() => {
    if (currentOwner.current !== owner) {
      currentOwner.current = owner;
      ownerGeneration.current += 1;
    }
    const cancelCompetingFocus = () => {
      const attempt = focusReturnAttempt.current;
      const active = document.activeElement;
      if (
        attempt &&
        active &&
        active !== document.body &&
        active !== document.documentElement &&
        active.isConnected &&
        active !== attempt.element
      ) {
        attempt.cancelled = true;
      }
    };
    document.addEventListener('focusin', cancelCompetingFocus, true);
    return () => {
      document.removeEventListener('focusin', cancelCompetingFocus, true);
      if (focusReturnAttempt.current)
        focusReturnAttempt.current.cancelled = true;
      focusReturnAttempt.current = undefined;
    };
  }, [owner]);
  const id = useId();
  const saved =
    recovery.owner === recoveryOwner && !recovery.error
      ? recovery.saved
      : undefined;
  const discardRecovery = () => {
    if (
      !recoveryOwner ||
      recovery.owner !== recoveryOwner ||
      !scope?.isCurrent()
    )
      return false;
    try {
      const kept = discardSaved(recoveryOwner, recoveryBaseline.current.saved);
      stopSending.current?.abort();
      stopLeftPage(saved);
      recoveryBaseline.current = { owner: recoveryOwner, saved: kept };
      setRecovery({ owner: recoveryOwner, saved: kept, error: false });
      // What was typed after the discarded message was not discarded.
      setDraft(writing.since);
      writing.clear();
      clearFiles();
      setRecipient(undefined);
      setLeadingPerson(undefined);
      setUnconfirmed(undefined);
      setUnconfirmedMessage(undefined);
      setNumber(undefined);
      setDraftOwner(writing.since ? owner : undefined);
      setReviewedBriefDigest(undefined);
      setPreview(undefined);
      setIncludeBrief(true);
      setRecoveryError(false);
      setShowDiscardRecovery(false);
      return true;
    } catch {
      setRecoveryError(true);
      return false;
    }
  };
  const sending = preparing;
  const writing = useWritingOn<typeof recipient>({
    sending,
    held: !!unconfirmed || !!unconfirmedMessage || connectionChanged,
    draft,
    fill: (text, to) => {
      setDraftOwner(owner);
      setDraft(text);
      if (to) setRecipient(to);
    },
    send: () => {
      void submit();
      return sendInFlight.current;
    },
  });
  /** The saved copy goes back into the box, to be read and sent again. */
  const restore = (copy: TaskRoomDraftRecovery) => {
    setDraft(copy.draft);
    setLeadingPerson(copy.leadingPerson);
    setIncludeBrief(copy.includeBrief);
    setReviewedBriefDigest(copy.reviewedBriefDigest);
    setNumber(copy.request && { ...copy.request, going: undefined });
    setDraftOwner(owner);
    setRecovery({ owner: recoveryOwner, saved: undefined, error: false });
  };
  /** A request that did not go out becomes text again, ready to be sent. */
  const backToText = (
    asked: TaskRoomWorkInput,
    text: string,
    agent: typeof recipient,
    refused: boolean,
  ) => {
    // The agent is chosen only where the text does not name it.
    const to = text && text !== asked.prompt ? undefined : agent;
    setRecipient(to);
    // Station has used up the number of a request it refused.
    setNumber(
      refused
        ? undefined
        : {
            operationId: asked.operationId,
            text,
            ...(to ? { agentId: to.id } : {}),
          },
    );
  };
  const { checking, personDecides } = useSavedRequest({
    saved,
    enabled: readable && !!recoveryOwner,
    readSaved: () => recoveryAt(recoveryOwner).saved,
    readRequests: () => requests.refetch(),
    onChanged: () => {
      const now = recoveryAt(recoveryOwner);
      recoveryBaseline.current = { owner: now.owner, saved: now.saved };
      setRecovery(now);
    },
    onEnd: (end) => {
      if (!saved) return;
      if (end.kind !== 'not-sent') {
        if (discardRecovery() && end.kind === 'unclear') setNotSent(UNCLEAR);
        return;
      }
      const asked = saved.unconfirmed;
      restore(saved);
      if (asked)
        backToText(asked, saved.draft.trim(), saved.recipient, end.refused);
      else setRecipient(saved.recipient);
      setKeptFiles(asked?.attachments ?? saved.attachments);
      setNotSent(
        end.refusal ??
          (saved.request?.going === 'files' ? PAGE_LEFT_FILES : PAGE_LEFT),
      );
    },
  });
  // A request this box holds without an answer: Station looks by itself.
  const held = useMemo(
    () =>
      unconfirmed && !sending && !connectionChanged
        ? { owner: '', draft: '', includeBrief: false, unconfirmed }
        : undefined,
    [unconfirmed, sending, connectionChanged],
  );
  useSavedRequest({
    saved: held,
    enabled: readable && !!recoveryOwner && !recovery.saved,
    readSaved: () => held,
    readRequests: () => requests.refetch(),
    onChanged: () => {},
    onEnd: (end) => {
      if (!held || !scope?.isCurrent()) return;
      if (end.kind !== 'not-sent') {
        if (discardRecovery() && end.kind === 'unclear') setNotSent(UNCLEAR);
        return;
      }
      backToText(held.unconfirmed, draft.trim(), recipient, end.refused);
      setUnconfirmed(undefined);
      if (!attachments.files.length) setKeptFiles(held.unconfirmed.attachments);
      setNotSent(end.refusal ?? NO_ANSWER);
    },
  });
  const { DiscardModal } = useUnsavedGuard(
    !!draft ||
      !!writing.since ||
      !!recipient ||
      !!unconfirmed ||
      !!unconfirmedMessage ||
      !!keptFiles?.length ||
      attachments.files.length > 0,
    discardRecovery,
    // A request on its way needs no answer from the person: it is sent also
    // when they open another page, and found again when they come back.
    () => !!sendingNow.current && !writing.since,
  );
  useLayoutEffect(() => {
    if (recovery.owner !== recoveryOwner) {
      if (!draft && !recipient && !unconfirmed && !unconfirmedMessage) {
        const next = recoveryAt(recoveryOwner);
        recoveryBaseline.current = { owner: next.owner, saved: next.saved };
        setRecovery(next);
      }
      return;
    }
    if (
      !recoveryOwner ||
      recovery.saved ||
      recovery.error ||
      !scope?.isCurrent() ||
      (draftOwner !== undefined && draftOwner !== owner)
    )
      return;
    try {
      recoveryBaseline.current = {
        owner: recoveryOwner,
        saved: saveTaskRoomDraft(
          {
            owner: recoveryOwner,
            draft,
            recipient,
            leadingPerson,
            includeBrief,
            reviewedBriefDigest,
            unconfirmed,
            unconfirmedMessage,
            attachments: keptFiles,
            request: number,
          },
          recoveryBaseline.current.saved,
        ),
      };
      setRecoveryError(false);
    } catch {
      setRecoveryError(true);
    }
  }, [
    recoveryOwner,
    recovery,
    draft,
    recipient,
    leadingPerson,
    includeBrief,
    reviewedBriefDigest,
    unconfirmed,
    unconfirmedMessage,
    keptFiles,
    number,
    scope,
    draftOwner,
    owner,
  ]);
  const pending = sending || attachments.busy;
  const inDoubt = !!unconfirmed || !!unconfirmedMessage;
  useEffect(() => {
    setNoAnswerYet(false);
    if (!sending || !(inDoubt || number?.going)) return;
    const timer = window.setTimeout(
      () => setNoAnswerYet(true),
      NO_ANSWER_SHOWS_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [sending, inDoubt, number?.going]);
  const [openForLonger, setOpenForLonger] = useState(false);
  useEffect(() => {
    setOpenForLonger(false);
    if (sending || !unconfirmed) return;
    const timer = window.setTimeout(
      () => setOpenForLonger(true),
      OPEN_REQUEST_SHOWS_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [sending, unconfirmed]);
  const leftOpen = !sending && (!unconfirmed || openForLonger);
  const recoveryHeld =
    !!recovery.saved || recovery.error || recovery.owner !== recoveryOwner;
  const recoveryLocked =
    !!unconfirmed || !!unconfirmedMessage || connectionChanged || recoveryHeld;
  const locked = pending || checkingBrief || recoveryLocked;
  // Sending never closes the box, only what is left unknown after it does.
  const boxLocked = sending ? connectionChanged || recoveryHeld : locked;
  const [teamOwner, setTeamOwner] = useState<string>();
  const [invitee, setInvitee] = useState<string>();
  // The brief goes to Agents only, so its choice shows once one is asked.
  const asksAgent =
    !!recipient ||
    (!startsWithSelectedPerson(draft, leadingPerson) &&
      agentsNamedBy(draft, options.data?.targets)?.agents.length === 1);
  const canInvite =
    flags.has('task-collaboration') &&
    readable &&
    writable &&
    projectSlug &&
    taskCreatedAt &&
    !recipient &&
    !locked &&
    scope?.isCurrent();
  useEffect(() => {
    if (!canInvite || teamOwner !== owner) setTeamOwner(undefined);
  }, [canInvite, teamOwner, owner]);
  useEffect(() => {
    if (!agentIntent) return;
    onAgentIntentHandled?.();
    if (!writable || locked || recipient) {
      setNotice('Finish or remove the current request first.');
      return;
    }
    if (agentIntent.kind === 'invite') {
      setInvitee(agentIntent.id);
      setTeamOwner(owner);
      return;
    }
    // Sending checks the Agent and this person's access again.
    briefSelection.current += 1;
    setDraftOwner(owner);
    setLeadingPerson(undefined);
    setReviewedBriefDigest(undefined);
    setRecipient({ id: agentIntent.id, name: agentIntent.name });
    textarea.current?.focus();
  }, [agentIntent, onAgentIntentHandled, writable, locked, recipient, owner]);
  const showReferences =
    flags.has('draft-references') &&
    readable &&
    writable &&
    !!recipient &&
    !recoveryLocked &&
    scope?.isCurrent();
  const removeRecipient = () => {
    briefSelection.current += 1;
    setRecipient(undefined);
    setReviewedBriefDigest(undefined);
  };
  useLayoutEffect(() => {
    if (!returnToMessage) return;
    if (
      returnToMessage.cancelled ||
      focusReturnAttempt.current !== returnToMessage ||
      returnToMessage.owner !== owner ||
      returnToMessage.generation !== ownerGeneration.current ||
      !returnToMessage.isCurrent() ||
      !scope?.isCurrent() ||
      !writable ||
      textarea.current !== returnToMessage.element
    ) {
      if (focusReturnAttempt.current === returnToMessage)
        focusReturnAttempt.current = undefined;
      setReturnToMessage(undefined);
      return;
    }
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== document.documentElement &&
      active.isConnected &&
      active !== returnToMessage.element
    ) {
      returnToMessage.cancelled = true;
      focusReturnAttempt.current = undefined;
      setReturnToMessage(undefined);
      return;
    }
    if (locked) return;
    focusReturnAttempt.current = undefined;
    setReturnToMessage(undefined);
    applyReturnFocus([returnToMessage.element], returnToMessage.element);
  }, [returnToMessage, owner, scope, writable, locked]);
  const candidates: RoomMentionCandidate[] = [
    ...(options.isError ? [] : (options.data?.targets ?? [])).map((target) => ({
      id: target.id,
      name: target.name,
      agent: true,
      handle: target.id,
      description: target.description,
      ready: target.ready,
      unavailableReason: target.unavailableReason,
    })),
    ...(room?.live?.participants ?? [])
      .filter(
        (participant) =>
          participant.publication === 'published' &&
          participant.actor.kind === 'human',
      )
      .map((participant) => ({
        id: participant.actor.actorId,
        name: participant.actor.label,
        agent: false,
        description: 'Here now',
        ready: true,
      })),
  ];
  const mention = useRoomMention({
    candidates,
    enabled: writable && !composing && !recipient && !locked,
    onPick(candidate, query) {
      setDraftOwner(owner);
      if (!candidate.agent) {
        if (!draft.slice(0, query.start).trim())
          setLeadingPerson(candidate.name);
        setDraft(
          draft.slice(0, query.start) +
            `@${candidate.name} ` +
            draft.slice(query.end),
        );
        textarea.current?.focus();
        return;
      }
      briefSelection.current += 1;
      setLeadingPerson(undefined);
      setRecipient({ id: candidate.id, name: candidate.name });
      setReviewedBriefDigest(undefined);
      setDraft(draft.slice(0, query.start) + draft.slice(query.end));
      textarea.current?.focus();
    },
  });
  const canReviewBrief =
    !!recipient &&
    includeBrief &&
    !unconfirmed &&
    readable &&
    !connectionChanged &&
    scope?.isCurrent() === true;
  const visibleBrief =
    canReviewBrief && !requests.isError ? requests.data?.context : undefined;
  const briefChanged =
    reviewedBriefDigest &&
    visibleBrief &&
    reviewedBriefDigest !== visibleBrief.digest;

  const previewLabel = checkingBrief
    ? 'Loading…'
    : briefChanged
      ? 'Brief changed'
      : 'Preview brief';

  /**
   * What Station says now, or nothing after a while: a reading waits for the
   * connection, and Send must not go out by itself when that returns. Leaving
   * the page cancels a reading of its own, so what goes on reads once more.
   */
  const readNow = async <T,>(query: {
    refetch(): Promise<{ isError: boolean; data?: T }>;
  }): Promise<T | undefined> => {
    for (let tries = 0; tries < 2; tries += 1) {
      const wasMounted = mounted.current;
      const result = await within(
        query.refetch(),
        READING_MS,
        sendingNow.current?.stop.signal,
      );
      if (result && !result.isError && result.data) return result.data;
      if (mounted.current || !wasMounted) return undefined;
    }
    return undefined;
  };
  const refreshBrief = async () => {
    const selection = ++briefSelection.current;
    const generation = ownerGeneration.current;
    const refreshed = await readNow(requests);
    if (
      currentOwner.current !== owner ||
      ownerGeneration.current !== generation ||
      !scope?.isCurrent() ||
      briefSelection.current !== selection
    )
      return;
    const sendingStop = sendingNow.current?.stop.signal;
    if (!refreshed && sendingStop) {
      if (!stoppedByPerson(sendingStop)) setNotSent(NO_ANSWER);
      return;
    }
    if (!refreshed?.context) {
      setNotice('Task brief is unavailable. Try again or uncheck the brief.');
      return;
    }
    return refreshed.context;
  };
  const previewBrief = async () => {
    if (locked || !canReviewBrief || !scope?.isCurrent()) return;
    setCheckingBrief(true);
    setNotice('');
    try {
      const saved = await refreshBrief();
      if (saved) {
        setReviewedBriefDigest((reviewed) => reviewed ?? saved.digest);
        setPreview(saved);
      }
    } finally {
      setCheckingBrief(false);
    }
  };
  const removeBrief = () => {
    setIncludeBrief(false);
    setReviewedBriefDigest(undefined);
    setPreview(undefined);
  };
  const submit = async ({
    confirmed,
    startInBusyFolder,
  }: {
    confirmed?: 'done' | 'canceled';
    startInBusyFolder?: true;
  } = {}) => {
    if (
      !writable ||
      checkingBrief ||
      sendInFlight.current ||
      currentOwner.current !== owner ||
      pending ||
      (!draft.trim() &&
        !attachments.files.length &&
        !keptFiles?.length &&
        !unconfirmed?.attachments?.length &&
        !unconfirmedMessage?.attachments?.length) ||
      connectionChanged ||
      recoveryHeld ||
      !scope?.isCurrent()
    )
      return;
    const focusedMessage =
      document.activeElement === textarea.current ? textarea.current : null;
    const sendGeneration = ownerGeneration.current;
    const focusAttempt = focusedMessage
      ? {
          element: focusedMessage,
          owner,
          generation: sendGeneration,
          isCurrent: () => scope.isCurrent(),
          cancelled: false,
        }
      : undefined;
    focusReturnAttempt.current = focusAttempt;
    let focusReturnQueued = false;
    setNotice('');
    setNotSent(undefined);
    sendInFlight.current = true;
    writing.ended('not-sent');
    setPreparing(true);
    let stop = new AbortController();
    stopSending.current = stop;
    let sent: RequestSending | undefined;
    let numbered = '';
    let reused = false;
    let handedOver = false;
    const stillMeant = () =>
      !stop.signal.aborted &&
      (mounted.current || (!!sent && !handedOver)) &&
      currentOwner.current === owner &&
      ownerGeneration.current === sendGeneration &&
      scope.isCurrent();
    try {
      if (!recipient && !unconfirmedMessage && draft.trim().startsWith('/')) {
        const statuses: Record<string, TaskStatus> = {
          '/done': 'done',
          '/blocked': 'blocked',
          '/review': 'review',
          '/cancel': 'canceled',
          '/start': 'in_progress',
        };
        const command = draft.trim().toLowerCase();
        const status = statuses[command];
        if (!status) {
          setNotice(
            'Commands: /start, /review, /done, /blocked, /cancel. Status changes follow the Task’s allowed transitions.',
          );
          return;
        }
        if (
          (status === 'done' || status === 'canceled') &&
          status !== confirmed
        ) {
          terminal.confirmStatusChange(status, () => {
            if (ownerGeneration.current === sendGeneration)
              void submit({ confirmed: status });
          });
          return;
        }
        try {
          await statusMutation.mutateAsync({
            taskId,
            status,
            requestScope: scope,
          });
          if (currentOwner.current !== owner || !scope.isCurrent()) return;
          writing.ended('sent');
          setDraft((current) => (current === draft ? '' : current));
          setNotice('');
        } catch (error) {
          if (currentOwner.current === owner)
            setNotice(describeStationFailure(error).body);
        }
        return;
      }
      if (unconfirmed && (!recipient || recipient.id !== unconfirmed.agentId)) {
        setNotice(
          'The saved request recipient could not be verified. No retry was sent.',
        );
        return;
      }
      let targets = options.isError ? undefined : options.data?.targets;
      if (
        !unconfirmedMessage &&
        (recipient ||
          (!startsWithSelectedPerson(draft, leadingPerson) &&
            /^@\S+\s+\S/.test(draft.trim())))
      ) {
        const text = draft.trim();
        const agentId = recipient?.id;
        reused =
          !unconfirmed && number?.text === text && number.agentId === agentId;
        const operationId =
          unconfirmed?.operationId ??
          (reused && number ? number.operationId : randomCorrelationId());
        sent = startSending(operationId, () => mounted.current);
        stop = sent.stop;
        stopSending.current = stop;
        sendingNow.current = sent;
        setNumber({
          operationId,
          text,
          ...(agentId ? { agentId } : {}),
          ...(unconfirmed
            ? {}
            : { going: attachments.files.length ? 'files' : 'text' }),
        });
        numbered = operationId;
        // Send works from the first moment, also before the lists are here.
        targets ??= (await readNow(options))?.targets;
        if (!stillMeant()) return;
        if (!targets) {
          setNotSent(NO_ANSWER);
          return;
        }
      }
      let selectedRecipient = recipient;
      let selectedDraft = draft;
      if (
        !selectedRecipient &&
        !unconfirmed &&
        !unconfirmedMessage &&
        !startsWithSelectedPerson(draft, leadingPerson)
      ) {
        const typed = agentsNamedBy(draft.trim(), targets);
        if (typed?.prompt) {
          if (typed.agents.length !== 1) {
            setNotice('Pick an agent from the list to send a request');
            return;
          }
          selectedRecipient = typed.agents[0];
          selectedDraft = typed.prompt;
        } else if (/^@/.test(draft.trim())) {
          setNotice('Pick an agent from the list to send a request');
          return;
        }
      }
      let latestBrief: TaskRoomContextSnapshot | undefined;
      const excess =
        selectedDraft.trim().length -
        (selectedRecipient ? REQUEST_MAX_CHARS : MESSAGE_MAX_CHARS);
      if (!unconfirmed && !unconfirmedMessage && excess > 0) {
        const by = excess.toLocaleString();
        setNotice(
          selectedRecipient
            ? `This request is too long for an agent. Shorten it by ${by} characters.`
            : `This message is too long for a Task’s chat. Shorten it by ${by} characters.`,
        );
        return;
      }
      if (selectedRecipient) {
        const currentRecipient = targets?.find(
          (target) => target.id === selectedRecipient.id && target.ready,
        );
        if (!currentRecipient) {
          setNotice(
            'This agent is unavailable. The request has been kept; no new attempt was sent.',
          );
          return;
        }
        const readsBrief = !unconfirmed && includeBrief;
        const listed =
          readsBrief ||
          (!!requests.data && !requests.isError) ||
          !!(await readNow(requests));
        if (!listed || !scope?.isCurrent()) {
          if (!stoppedByPerson(stop.signal)) setNotSent(NO_ANSWER);
          return;
        }
        if (readsBrief) {
          latestBrief = await refreshBrief();
          if (!latestBrief || !scope.isCurrent()) return;
          if (
            reviewedBriefDigest &&
            latestBrief.digest !== reviewedBriefDigest
          ) {
            setPreview(latestBrief);
            return;
          }
        }
      }
      const uploaded =
        unconfirmed || unconfirmedMessage
          ? []
          : await Promise.race([
              attachments.prepare(undefined, !!selectedRecipient),
              stopped(stop.signal),
            ]);
      const selectedAttachments = unconfirmed?.attachments ??
        unconfirmedMessage?.attachments ?? [
          ...(keptFiles ?? []),
          ...(uploaded ?? []),
        ];
      if (!stillMeant()) {
        if (stop.signal.reason === TOO_LATE) setNotSent(NO_ANSWER);
        return;
      }
      if (selectedAttachments.length > CHAT_ATTACHMENT_MAX_COUNT) {
        setNotice(
          `A message takes up to ${CHAT_ATTACHMENT_MAX_COUNT} files. Remove some to send it.`,
        );
        return;
      }
      if (selectedRecipient) {
        const prompt = selectedDraft.trim() || 'See attached files.';
        const input = unconfirmed ?? {
          operationId: numbered,
          agentId: selectedRecipient.id,
          prompt,
          ...(selectedAttachments.length
            ? { attachments: selectedAttachments }
            : {}),
          ...(startInBusyFolder ? { startInBusyFolder } : {}),
          ...(includeBrief && latestBrief
            ? {
                context: {
                  version: latestBrief.version,
                  digest: latestBrief.digest,
                },
              }
            : {}),
        };
        if (!unconfirmed) briefSelection.current += 1;
        if (!recoveryOwner) {
          setNotice(
            'Request recovery is unavailable on this connection. Nothing was sent.',
          );
          return;
        }
        try {
          persistRecovery({
            owner: recoveryOwner,
            draft,
            recipient: {
              id: selectedRecipient.id,
              name: selectedRecipient.name,
            },
            leadingPerson,
            includeBrief,
            reviewedBriefDigest,
            unconfirmed: input,
          });
        } catch {
          setRecoveryError(true);
          setNotice(
            'Recovery could not be updated. No new attempt was sent; any earlier request remains unconfirmed.',
          );
          return;
        }
        setRecipient({
          id: selectedRecipient.id,
          name: selectedRecipient.name,
        });
        setUnconfirmed(input);
        setNumber((kept) => kept && { ...kept, going: undefined });
        const ask = () =>
          untilAnswered({
            send: () => {
              handedOver = true;
              const attempt = request.mutateAsync(input).then((outcome) => {
                const refusal = refusalOf(outcome);
                if (refusal && !mounted.current)
                  keepRefusal(input.operationId, refusal);
                return outcome;
              });
              return sent?.try(attempt) ?? attempt;
            },
            isRefusal: (error, first) =>
              !!plainRefusal(error) ||
              (first && error instanceof TaskRoomWorkNotSentError),
            stillMeant,
            stop: stop.signal,
            answerWithinMs: 60_000,
            since: sent?.since,
          });
        let answer = await ask();
        // An earlier try is still starting. How it ends is not known yet, so
        // Station is asked again under the same number until it is.
        for (
          let looks = 1;
          answer.kind === 'answered' &&
          answer.value.kind === 'recorded' &&
          answer.value.record.state === 'starting' &&
          stillMeant() &&
          !stop.signal.aborted;
          looks += 1
        ) {
          setStillStarting(true);
          await pause(Math.min(1_000 * looks, 10_000), stop.signal);
          answer = await ask();
        }
        setStillStarting(false);
        const neverSent =
          answer.kind === 'answered' ? refusalOf(answer.value) : undefined;
        // What the person had: the agent is chosen only where the text does
        // not name it.
        const asBefore =
          draft.trim() && draft.trim() !== input.prompt
            ? undefined
            : { id: selectedRecipient.id, name: selectedRecipient.name };
        if (!stillMeant()) return;
        if (answer.kind === 'answered') {
          // Answered: a next request is a new one, unless this one is still open.
          if (neverSent || answer.value.kind === 'recorded')
            setNumber(undefined);
          const outcome = answer.value;
          if (neverSent) {
            setUnconfirmed(undefined);
            setNotSent(neverSent);
            // Files chosen before a reload are known to the request alone.
            setRecipient(asBefore);
            if (!attachments.files.length) setKeptFiles(input.attachments);
          } else if (
            outcome.kind === 'refused' &&
            outcome.reason === 'conflict' &&
            reused
          ) {
            // The first one arrived after all, with another brief or files.
            setUnconfirmed(undefined);
            setNumber(undefined);
            setNotSent(UNCLEAR);
          } else if (outcome.kind === 'refused') {
            const earlier = !!unconfirmed || !answer.first;
            if (!earlier) setUnconfirmed(undefined);
            setNotice(
              earlier
                ? `Retry refused: ${outcome.reason}. The original request remains unconfirmed.`
                : `Agent request refused: ${outcome.reason}. Draft retained.`,
            );
          } else {
            writing.ended('sent');
            setDraft((current) => (current === draft ? '' : current));
            setRecipient(undefined);
            clearFiles();
            setReviewedBriefDigest(undefined);
            setIncludeBrief(true);
            setUnconfirmed(undefined);
            // The room shows a dispatched Agent at work.
            setNotice(
              outcome.record.state === 'dispatched'
                ? ''
                : 'Agent request recorded. Execution is not confirmed.',
            );
          }
        } else if (
          answer.kind === 'refused' &&
          answer.error instanceof TaskRoomWorkNotSentError
        ) {
          if (!unconfirmed) {
            setUnconfirmed(undefined);
            setRecipient(asBefore);
          }
          setNotice(
            unconfirmed
              ? `${describeStationFailure(answer.error).body} The original request is still unconfirmed.`
              : describeStationFailure(answer.error).body,
          );
        }
        return;
      }
      const input = unconfirmedMessage ?? {
        proposalId: randomCorrelationId(),
        text: draft.trim() || 'Attached files',
        ...(selectedAttachments.length
          ? { attachments: selectedAttachments }
          : {}),
        occurredAt: new Date().toISOString(),
      };
      if (!recoveryOwner) {
        setNotice(
          'Message recovery is unavailable on this connection. Nothing was sent.',
        );
        return;
      }
      try {
        persistRecovery({
          owner: recoveryOwner,
          draft,
          leadingPerson,
          includeBrief,
          unconfirmedMessage: input,
        });
      } catch {
        setRecoveryError(true);
        setNotice(
          'Recovery could not be updated. No new attempt was sent; any earlier message remains unconfirmed.',
        );
        return;
      }
      setUnconfirmedMessage(input);
      const answer = await untilAnswered({
        send: () => message.mutateAsync(input),
        isRefusal: (error) => !!plainRefusal(error),
        stillMeant,
        stop: stop.signal,
        answerWithinMs: 20_000,
      });
      if (!stillMeant() || stop.signal.aborted) return;
      if (answer.kind === 'answered') {
        if (
          answer.value.kind === 'committed' ||
          answer.value.kind === 'duplicate'
        ) {
          if (focusAttempt && !focusAttempt.cancelled) {
            focusReturnQueued = true;
            setReturnToMessage(focusAttempt);
          }
          writing.ended('sent');
          setDraft((current) => (current === draft ? '' : current));
          setLeadingPerson(undefined);
          clearFiles();
          setUnconfirmedMessage(undefined);
        } else {
          setUnconfirmedMessage(undefined);
          if (!attachments.files.length) setKeptFiles(selectedAttachments);
          setNotice('Message rejected. Draft retained.');
        }
      } else if (
        // A no to a later try says nothing about the first one.
        answer.kind === 'refused' &&
        answer.first &&
        !unconfirmedMessage
      ) {
        setUnconfirmedMessage(undefined);
        setNotice(plainRefusal(answer.error) ?? '');
      }
    } catch (error) {
      setNotice(describeStationFailure(error).body);
    } finally {
      if (!focusReturnQueued && focusReturnAttempt.current === focusAttempt)
        focusReturnAttempt.current = undefined;
      sendInFlight.current = false;
      sent?.finished();
      sendingNow.current = undefined;
      if (!pageIsClosing())
        setNumber((kept) =>
          kept?.going ? { ...kept, going: undefined } : kept,
        );
      stopSending.current = undefined;
      setPreparing(false);
    }
  };
  const checkingSaved = !notSent && checking;
  return (
    <div
      className={`task-room-composer${compact ? ' task-room-composer--compact' : ''}`}
    >
      {saved &&
        (!(saved.unconfirmed || saved.request?.going) || personDecides) && (
          <section aria-label="Saved Task draft">
            <p>
              {saved.unconfirmed
                ? 'A saved agent request has an unknown outcome. Restore it to review or retry the exact same request. It may already be running.'
                : saved.unconfirmedMessage
                  ? 'A saved message has an unknown outcome. Restore it to review or retry the exact same message.'
                  : saved.request?.going
                    ? 'Your request is still being sent. Restore it to stop that and send it yourself.'
                    : 'A draft was saved in this tab. Restore it to review before sending.'}
            </p>
            <Button
              disabled={!writable || !readable || !scope?.isCurrent()}
              onClick={() => {
                if (!scope?.isCurrent()) return;
                const agents = options.isError
                  ? undefined
                  : options.data?.targets;
                // Unread agents hold nothing up: sending checks them again.
                if (
                  saved.recipient &&
                  agents &&
                  !agents.some(
                    (agent) => agent.id === saved.recipient?.id && agent.ready,
                  )
                ) {
                  setNotice(
                    'The saved agent is unavailable. Reconnect before restoring this request.',
                  );
                  return;
                }
                stopLeftPage(saved);
                restore(saved);
                setRecipient(saved.recipient);
                setUnconfirmed(saved.unconfirmed);
                setUnconfirmedMessage(saved.unconfirmedMessage);
                setKeptFiles(saved.attachments);
                if (saved.request?.going === 'files')
                  setNotSent(PAGE_LEFT_FILES);
              }}
            >
              Restore saved draft
            </Button>
            <Button
              variant="secondary"
              onClick={() => setShowDiscardRecovery(true)}
            >
              Discard saved draft
            </Button>
          </section>
        )}
      {(recovery.error || recoveryError) && (
        <p role="alert">
          The draft could not be saved or restored. Keep this tab open; request
          recovery is unavailable.
        </p>
      )}
      <div className="task-room-send-notices">
        {(inDoubt ? noAnswerYet || stillStarting || leftOpen : noAnswerYet) && (
          <div className={sendNoticeClass(!sending && !stillStarting)}>
            {!sending && !stillStarting ? <WarningGlyph /> : <InfoGlyph />}
            <p role="status">
              {doubt({
                asked: !unconfirmedMessage,
                trying: sending,
                waiting: writing.waiting > 0,
                starting: stillStarting,
              })}
            </p>
            <Button
              variant="ghost"
              size="sm"
              disabled={connectionChanged}
              onClick={() => setShowDiscardRecovery(true)}
            >
              Discard
            </Button>
          </div>
        )}
        {(notSent || checkingSaved || notice) && (
          <div className={sendNoticeClass(!!notSent || !!notice)}>
            {notSent || notice ? <WarningGlyph /> : <InfoGlyph />}
            <p role="status">
              {notSent && <AgentRequestNotSent refusal={notSent} />}
              {checkingSaved &&
                'Station is finding out whether your request was sent.'}
              {(notSent || checkingSaved) && notice && ' '}
              {notice}
            </p>
            {notSent?.reason === 'folder-busy' && notSent.canStartAnyway && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!writable || locked || !scope}
                onClick={() => void submit({ startInBusyFolder: true })}
              >
                Start now anyway
              </Button>
            )}
          </div>
        )}
      </div>
      <RoomComposer
        id={`${id}-message`}
        label="Message the Task"
        placeholder="Message the Task…"
        value={sending && !connectionChanged ? writing.next : draft}
        textareaRef={textarea}
        disabled={!writable || boxLocked || !scope}
        onValueChange={(value, caret) => {
          if (sending) {
            writing.setNext(value);
            return;
          }
          setNotice('');
          setNotSent(undefined);
          setDraftOwner(owner);
          setDraft(value);
          if (!startsWithSelectedPerson(value, leadingPerson))
            setLeadingPerson(undefined);
          mention.find(value, caret);
        }}
        onSend={() => {
          if (composing) return;
          if (sending) writing.putInLine(recipient);
          else void submit();
        }}
        queuesWhilePending={sending && !!writing.next.trim()}
        canSend={
          writable &&
          !recoveryHeld &&
          !connectionChanged &&
          !!scope &&
          (!!draft.trim() ||
            (sending && !!writing.next.trim()) ||
            attachments.files.length > 0 ||
            !!keptFiles?.length ||
            !!unconfirmed?.attachments?.length ||
            !!unconfirmedMessage?.attachments?.length)
        }
        pending={pending}
        sendLabel={
          unconfirmedMessage
            ? 'Retry same room message'
            : unconfirmed
              ? 'Retry same agent request'
              : recipient
                ? `Ask ${recipient.name}`
                : 'Send to task room'
        }
        attachments={{
          port: attachments,
          locked: !writable || locked || !scope,
          owner,
        }}
        inputProps={{
          'aria-controls': mention.open ? `${id}-agents` : undefined,
          'aria-activedescendant':
            mention.open && mention.filtered.length
              ? `${id}-agents-option-${mention.selected}`
              : undefined,
          'aria-describedby': `${id}-help`,
          onCompositionStart: () => setComposing(true),
          onCompositionEnd: (event) => {
            setComposing(false);
            mention.find(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
            );
          },
          onClick: (event) =>
            mention.find(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
            ),
          onKeyDown: mention.onKeyDown,
        }}
        above={
          (recipient && !showReferences) || keptFiles?.length ? (
            <>
              {recipient && !showReferences && (
                <fieldset
                  className="room-composer__chip"
                  aria-label="Agent recipient"
                >
                  Asking <strong>@{recipient.name}</strong>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={locked}
                    aria-label={`Remove ${recipient.name}`}
                    onClick={removeRecipient}
                  >
                    Remove
                  </Button>
                </fieldset>
              )}
              {!!keptFiles?.length && (
                <fieldset
                  className="room-composer__chip"
                  aria-label="Files that go with your message"
                >
                  {keptFiles.map(({ name }) => name).join(', ')}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={locked}
                    aria-label="Remove files"
                    onClick={() => setKeptFiles(undefined)}
                  >
                    Remove
                  </Button>
                </fieldset>
              )}
            </>
          ) : undefined
        }
        tools={
          <>
            {!recipient && (
              <Button
                size="sm"
                className="task-room-agent-action"
                disabled={!writable || locked}
                onClick={() => {
                  setDraftOwner(owner);
                  mention.openAt(draft.length);
                  textarea.current?.focus();
                }}
              >
                Ask an agent
              </Button>
            )}
            {canInvite && (
              <Button
                size="sm"
                variant="ghost"
                aria-haspopup="dialog"
                onClick={() => {
                  setInvitee(undefined);
                  setTeamOwner(owner);
                }}
              >
                Invite team
              </Button>
            )}
            {showReferences && recipient && (
              <fieldset
                className="task-room-recipient"
                aria-label="Agent recipient"
              >
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={locked}
                  title={`Remove ${recipient.name}`}
                  aria-label={`Remove ${recipient.name}`}
                  onClick={removeRecipient}
                >
                  <strong>@{recipient.name}</strong>
                  <CloseGlyph />
                </Button>
              </fieldset>
            )}
            {showReferences && (
              <Suspense
                fallback={<SkeletonBlock label="Loading Task references" />}
              >
                <TaskReferenceMenu
                  key={owner}
                  disabled={locked}
                  onDiscard={() => setShowDiscardRecovery(true)}
                  taskId={taskId}
                  taskCreatedAt={taskCreatedAt}
                  projectSlug={projectSlug}
                  context={
                    !requests.isError ? requests.data?.context : undefined
                  }
                  draft={draft}
                  onAdd={(request) => {
                    if (!scope?.isCurrent() || currentOwner.current !== owner)
                      return;
                    setDraftOwner(owner);
                    setDraft((current) =>
                      current ? `${current}\n\n${request}` : request,
                    );
                    textarea.current?.focus();
                  }}
                />
              </Suspense>
            )}
            {asksAgent && (
              <label className="task-room-brief-choice">
                <input
                  type="checkbox"
                  aria-label="Include brief"
                  checked={includeBrief}
                  disabled={locked}
                  onChange={(event) =>
                    event.currentTarget.checked
                      ? setIncludeBrief(true)
                      : removeBrief()
                  }
                />
                {showReferences ? 'Brief' : 'Include brief'}
              </label>
            )}
            {canReviewBrief &&
              (compact ? (
                <IconButton
                  className="room-composer__tool"
                  aria-label={previewLabel}
                  aria-haspopup="dialog"
                  disabled={locked}
                  onClick={() => void previewBrief()}
                >
                  {briefChanged ? <WarningGlyph /> : <DocumentGlyph />}
                </IconButton>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-haspopup="dialog"
                  disabled={locked}
                  onClick={() => void previewBrief()}
                >
                  {previewLabel}
                </Button>
              ))}
          </>
        }
        below={
          <>
            <RoomMentionPicker
              id={`${id}-agents`}
              state={mention}
              loading={options.isLoading}
              failed={options.isError}
              onClearQuery={() => {
                const query = mention.mention;
                if (!query) return;
                setDraft(
                  `${draft.slice(0, query.start)}@${draft.slice(query.end)}`,
                );
                mention.openAt(query.start);
                textarea.current?.focus();
              }}
            />
            {visibleBrief?.text.includes('Brief shortened to fit') && (
              <p className="room-composer__status" role="status">
                The brief exceeds 16,000 characters. A shortened version with a
                notice will be attached.
              </p>
            )}
            <p className="sr-only" id={`${id}-help`}>
              Enter to send, Shift+Enter for a new line. Type @ for agents and
              people, / for commands.
            </p>
          </>
        }
      />
      {canInvite && scope && teamOwner === owner && (
        <Suspense fallback={<SkeletonBlock label="Loading team" />}>
          <TaskTeamInvitation
            key={owner}
            scope={scope}
            projectSlug={projectSlug}
            taskId={taskId}
            taskCreatedAt={taskCreatedAt}
            invitee={invitee}
            onClose={() => setTeamOwner(undefined)}
            onPosted={() => {
              setTeamOwner(undefined);
              setNotice('Invitation posted. Request work separately.');
            }}
          />
        </Suspense>
      )}
      {connectionChanged ? (
        <p role="alert">
          This draft belongs to the previous connection or Task. Reopen that
          Task to resolve it.
        </p>
      ) : null}
      {preview && visibleBrief && (
        <TaskRoomBriefPreview
          brief={preview}
          changed={preview.digest !== reviewedBriefDigest}
          onClose={() => setPreview(undefined)}
          onAccept={() => {
            setReviewedBriefDigest(preview.digest);
            setPreview(undefined);
          }}
          onRemove={removeBrief}
        />
      )}
      <ConfirmModal
        isOpen={showDiscardRecovery}
        title="Discard saved draft?"
        message="What wasn’t sent yet is stopped. A request that was already sent may still run."
        confirmLabel="Discard"
        variant="warning"
        onConfirm={discardRecovery}
        onCancel={() => setShowDiscardRecovery(false)}
      />
      {terminal.modal}
      <DiscardModal />
    </div>
  );
}
