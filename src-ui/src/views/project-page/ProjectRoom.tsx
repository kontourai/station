import {
  isProjectRoomUuid,
  PROJECT_ROOM_DEFAULT_CHANNEL_NAME,
  PROJECT_ROOM_DISK_LOW_CODE,
  PROJECT_ROOM_FILES_UNAVAILABLE_CODE,
  PROJECT_ROOM_FORBIDDEN_CODE,
  PROJECT_ROOM_LIMITS,
  type ProjectRoomAttachment,
} from '@kontourai/station-contracts/project-room';
import type { ProjectRoomAgentActivity } from '@kontourai/station-contracts/project-room-browser';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  type ApiRequestScope,
  fetchProjectRoomAttachment,
  isProjectRoomAccessError,
  PROJECT_ROOM_HISTORY_MAX_PAGES,
  PROJECT_ROOM_RETAINED_REREAD_MESSAGES,
  type ProjectRoomAgentHandle,
  type ProjectRoomAgentIntent,
  type ProjectRoomBrowserView,
  type ProjectRoomMessageIntent,
  ProjectRoomProtocolError,
  parseProjectRoomAgentIntent,
  uploadProjectRoomAttachments,
  useProjectRoom,
  useProjectRoomAgent,
  useProjectRoomChannels,
  useProjectRoomHistorySpan,
  useProjectRoomMembers,
  useProjectRoomRetainedHistory,
  workingProjectRoomAgents,
} from '@kontourai/station-sdk/project-rooms';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { IconButton } from '../../components/IconButton';
import {
  ArrowLeftGlyph,
  CheckGlyph,
  EditGlyph,
  PeopleGlyph,
  ReturnGlyph,
} from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import {
  RoomAgentActivity,
  type RoomAgentPhase,
} from '../../components/room/RoomAgentActivity';
import { RoomAgentProfile } from '../../components/room/RoomAgentProfile';
import {
  RoomAttachmentList,
  type RoomAttachmentSource,
} from '../../components/room/RoomAttachmentList';
import { RoomAvatar } from '../../components/room/RoomAvatar';
import { RoomComposer } from '../../components/room/RoomComposer';
import {
  RoomConversation,
  type RoomConversationRow,
} from '../../components/room/RoomConversation';
import {
  type RoomMentionCandidate,
  RoomMentionPicker,
  useRoomMention,
} from '../../components/room/RoomMentionPicker';
import {
  ReactGlyph,
  RoomEmojiPicker,
  RoomReactionBar,
  RoomReactionsSheet,
  type RoomReactionView,
  TrashGlyph,
} from '../../components/room/RoomReactions';
import { RoomThreadSummary } from '../../components/room/RoomThreadSummary';
import {
  type RoomMentionPerson,
  roomMentionsIn,
  roomTypingLabel,
} from '../../components/room/roomMentions';
import {
  CopyWords,
  OnlyKeptHere,
  UnsentChannelNotes,
  unsentReason,
} from '../../components/room/UnsentChannelNotes';
import { useMarkRoomRead } from '../../components/room/useMarkRoomRead';
import {
  roomDraftIsSaved,
  useRoomDraftValue,
} from '../../components/room/useRoomDraft';
import { useUnsentChannelMessages } from '../../components/room/useUnsentChannelMessages';
import {
  Empty,
  ErrorState,
  LastingState,
  SkeletonBlock,
} from '../../components/state';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport';
import { useProjectRoomMessageActions } from '../../hooks/useProjectRoomMessageActions';
import { useRoomAttachments } from '../../hooks/useRoomAttachments';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { raiseAccessDoubt } from '../../lib/accessDoubt';
import { messageProjectAgent } from '../../lib/messageProjectAgent';
import {
  draftAwaitsPerson,
  joinDraftText,
  usePersonalDraftKey,
} from '../../lib/personalDraft';
import { settledHeight, useSettledHeightRef } from '../../lib/settled-height';
import { isUnfinishedProject } from '../../lib/unfinished-project';
import type { UnsentChannelMessage } from '../../lib/unsentChannelMessages';
import { isStationTransportFailure } from '../../utils/stationTransportFailure';
import {
  RoomCoordinatorBar,
  RoomCoordinatorCard,
  type RoomCoordinatorPorts,
  useRoomCoordinatorEnabled,
} from './ProjectRoomCoordinator';
import './ProjectRoom.css';
import {
  type ChannelScreen,
  currentProjectRoomChannel,
  ProjectRoomChannelHeader,
} from './ProjectRoomChannels';
import { ProjectWaitingOnYouDot } from './ProjectWaitingOnYouDot';
import { useProjectSearch } from './project-room-navigation';
import { RoomFollow } from './RoomFollow';
import { RoomStandbySetup } from './RoomStandbySetup';
import { UnfinishedProjectSetup } from './UnfinishedProjectSetup';
import { useFillPageHeight } from './useFillPageHeight';

/** No answer about the room: the server failed or could not be reached. */
const isRoomOutage = (error: unknown) =>
  error instanceof StationHttpError
    ? error.status >= 500
    : isStationTransportFailure(error);

export interface ProjectRoomProps {
  slug: string;
  projectId: string;
  /** The Project's folder, for a reader who may know it. */
  folder?: string;
  /** `draftRecoveryKey` is the shell's non-secret reload partition. */
  requestScope: ApiRequestScope & { draftRecoveryKey?: string };
  variant?: 'preview' | 'full';
  /** The preview's Open room, with the channel it shows. */
  onOpenRoom?(channelId: string | undefined): void;
  /**
   * The room destination's channel, owned by the route (#4795), so a link,
   * the sidebar and Back all address it; `id` absent is the default channel.
   * Without it the room remembers its own selection.
   */
  routeChannel?: { id: string | undefined };
  /** Called when the reader picks a channel the route should show. */
  onRouteChannel?(channelId: string | undefined): void;
  /**
   * Threads (#4795): the open thread's root message, owned by the route.
   * Without it replies stay inline, as in the Overview preview.
   */
  thread?: {
    rootId: string | undefined;
    open(rootId: string | undefined): void;
  };
  /** A phone's full-screen conversation (#4795): a back button replaces the page chrome. */
  screen?: { backLabel: string; onBack(): void };
}
function scopeKey(props: ProjectRoomProps) {
  return JSON.stringify([
    props.requestScope.apiBase,
    props.requestScope.authorityKey,
    props.projectId,
    props.slug,
  ]);
}
const SELECTED_CHANNEL_PREFIX = 'station-project-room-channel:';
function readSelectedChannel(key: string | undefined) {
  if (!key) return undefined;
  try {
    const value = sessionStorage.getItem(SELECTED_CHANNEL_PREFIX + key);
    return value && isProjectRoomUuid(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
function writeSelectedChannel(key: string | undefined, value?: string) {
  if (!key) return;
  try {
    if (value) sessionStorage.setItem(SELECTED_CHANNEL_PREFIX + key, value);
    else sessionStorage.removeItem(SELECTED_CHANNEL_PREFIX + key);
  } catch {
    // Storage refused: the selection lasts for this view only.
  }
}
/** Session keys that begin with `prefix`, read before any is removed. */
function storageKeysWith(prefix: string) {
  const keys: string[] = [];
  for (let index = 0; index < sessionStorage.length; index += 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}
export function ProjectRoom(props: ProjectRoomProps) {
  const key = scopeKey(props);
  const partition =
    props.requestScope.draftRecoveryKey ?? props.requestScope.authorityKey;
  const room = [
    props.requestScope.apiBase,
    props.projectId,
    props.slug,
    'project-room',
  ];
  // The room's own place in this tab, whoever is reading: it follows the
  // reload partition, not the activation epoch in `key`, which changes on
  // every reload (#4810 review 1).
  const roomKey =
    partition && room.every(Boolean)
      ? JSON.stringify([partition, ...room])
      : undefined;
  // The channel on screen, remembered per reload partition so a reload
  // returns to it; absent is the default channel.
  const [selection, setSelection] = useState(() => ({
    roomKey,
    channelId: readSelectedChannel(roomKey),
  }));
  const remembered =
    selection.roomKey === roomKey
      ? selection.channelId
      : readSelectedChannel(roomKey);
  const routeOwned = !!props.routeChannel;
  const routeChannelId = props.routeChannel?.id;
  const channelId = routeOwned ? routeChannelId : remembered;
  // The route's channel is also the one the Overview preview shows next.
  useEffect(() => {
    if (routeOwned) writeSelectedChannel(roomKey, routeChannelId);
  }, [routeOwned, routeChannelId, roomKey]);
  const { onRouteChannel } = props;
  const selectChannel = useCallback(
    (next: string | undefined) => {
      writeSelectedChannel(roomKey, next);
      setSelection({ roomKey, channelId: next });
      onRouteChannel?.(next);
    },
    [roomKey, onRouteChannel],
  );
  // Drafts belong to their writer as well. `#general` has the room's own key;
  // another channel adds its identity (#4792).
  const roomDrafts = usePersonalDraftKey(partition, ...room);
  const channelDraft = usePersonalDraftKey(
    partition,
    ...room,
    'channel',
    channelId,
  );
  const draftKey = channelId ? channelDraft : roomDrafts;
  // Each channel is its own session: drafts and retained sends stay per room.
  const storageKey = `station-project-room:${key}${channelId ? `:channel:${channelId}` : ''}`;
  const previous = useRef({ key, roomKey, roomDrafts });
  useLayoutEffect(() => {
    const prior = previous.current;
    if (prior.key !== key) {
      // Authority switches retire the prior browser's retained proposals,
      // in every channel.
      try {
        for (const stale of storageKeysWith(
          `station-project-room:${prior.key}`,
        ))
          sessionStorage.removeItem(stale);
        // A different partition (another credential) retires its drafts and
        // channel selection too.
        if (prior.roomKey && prior.roomKey !== roomKey) {
          if (prior.roomDrafts)
            for (const stale of storageKeysWith(
              `station-room-draft:${prior.roomDrafts.slice(0, -1)}`,
            ))
              sessionStorage.removeItem(stale);
          sessionStorage.removeItem(SELECTED_CHANNEL_PREFIX + prior.roomKey);
        }
      } catch {
        /* Sending requires successful storage separately. */
      }
    }
    previous.current = { key, roomKey, roomDrafts };
  }, [key, roomKey, roomDrafts]);
  return (
    <ProjectRoomSession
      key={storageKey}
      {...props}
      storageKey={storageKey}
      draftKey={draftKey}
      channelId={channelId}
      onSelectChannel={selectChannel}
    />
  );
}
/** One history read: its messages, and its place in the SDK read order. */
type HistoryRead = {
  messages: RoomMessage[];
  readSeq: number;
  rolledByLiveAppend?: boolean;
};
type RoomMessage = NonNullable<
  ReturnType<typeof useProjectRoom>['history']['data']
>['pages'][number]['messages'][number];

/**
 * Messages already shown for this room. Discovery can replace the active
 * history query, and live appends can roll its newest window in place.
 * Keeping rows that leave these windows preserves the reader's place.
 *
 * Rows kept from a window the room has moved past are owned by no history
 * query, so `reread` brings them up to date (#4797): each new read of that
 * span is applied once, and the live windows always win over it. A kept row
 * older than the re-read span is retired rather than shown stale, and
 * `unloaded` says so until the reader loads earlier messages again; an open
 * thread whose root is retired seeks it again from the live history, within
 * the windows a room keeps (#4855).
 */
function useRoomMessages(
  roomId: string | undefined,
  pages: HistoryRead[],
  reread: HistoryRead | undefined,
  recheck: HistoryRead | undefined,
) {
  const retained = useRef<{
    roomId?: string;
    byId: Map<string, RoomMessage>;
    /** The SDK read order of the read that last set each row. */
    readById: Map<string, number>;
    rereadSeq?: number;
    recheckSeq?: number;
    live: Set<string>;
    unloaded?: boolean;
  }>({ byId: new Map(), readById: new Map(), live: new Set() });
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  if (retained.current.roomId !== roomId)
    retained.current = {
      roomId,
      byId: new Map(),
      readById: new Map(),
      rereadSeq: reread?.readSeq,
      recheckSeq: recheck?.readSeq,
      live: new Set(),
    };
  // A read that started earlier never replaces what a later one set, from
  // whichever source either came (#4852 review).
  const put = (read: HistoryRead) => {
    for (const message of read.messages)
      if (
        (retained.current.readById.get(message.messageId) ?? 0) <= read.readSeq
      ) {
        retained.current.byId.set(message.messageId, message);
        retained.current.readById.set(message.messageId, read.readSeq);
      }
  };
  for (const source of [
    { read: reread, key: 'rereadSeq' as const },
    { read: recheck, key: 'recheckSeq' as const },
  ])
    if (source.read && retained.current[source.key] !== source.read.readSeq) {
      retained.current[source.key] = source.read.readSeq;
      put(source.read);
    }
  for (const page of pages) put(page);
  const fetched = pages.flatMap((page) => page.messages);
  if (fetched.length) {
    const refreshable =
      Math.min(...fetched.map((message) => message.seq)) -
      1 -
      PROJECT_ROOM_RETAINED_REREAD_MESSAGES;
    for (const [id, message] of retained.current.byId)
      if (message.seq <= refreshable) {
        retained.current.byId.delete(id);
        retained.current.readById.delete(id);
        retained.current.unloaded = true;
      }
  }
  // Rows that were live and no longer are: their last read may be from a
  // window whose refresh was cancelled as the tail moved, so they are read
  // again now rather than at the next live event (#4852 review).
  const live = new Set(fetched.map((message) => message.messageId));
  // A contiguous live append already left these rows current. Keep them
  // under the retained-history reader without fetching once per new message.
  const left = (pages[0]?.rolledByLiveAppend ? [] : [...retained.current.live])
    .filter((id) => !live.has(id))
    .map((id) => retained.current.byId.get(id))
    .filter((message): message is RoomMessage => !!message)
    .map((message) => message.seq);
  retained.current.live = live;
  return {
    messages: [...retained.current.byId.values()].sort((a, b) => a.seq - b.seq),
    unloaded: !!retained.current.unloaded,
    /** Rows that just left the live windows, to be read again. */
    left: left.length
      ? { after: Math.min(...left) - 1, end: Math.max(...left) }
      : undefined,
    /** Earlier messages loaded again: the unloaded notice is done. */
    acknowledgeUnloaded: () => {
      if (!retained.current.unloaded) return;
      retained.current.unloaded = false;
      rerender();
    },
  };
}
/**
 * The shown rows older than every live history window: the span the retained
 * re-read covers, through the message just before the oldest live one.
 */
function retainedSpan(
  shown: RoomMessage[],
  fetched: RoomMessage[],
): { after: number; end: number } | undefined {
  if (!fetched.length) return undefined;
  const oldestLive = Math.min(...fetched.map((message) => message.seq));
  const oldestShown = shown[0]?.seq;
  return oldestShown !== undefined && oldestShown < oldestLive
    ? { after: oldestShown - 1, end: oldestLive - 1 }
    : undefined;
}

/** What a Project room keeps for an unsent message (#4810 review 3). */
interface ProjectRoomDraft {
  text: string;
  replyTo?: string;
  recipient?: { id: string; name: string };
  /** People picked from the `@` list (#4799); the text says which remain. */
  people?: RoomMentionPerson[];
  /**
   * This edit's identity (#4855): new on every edit and kept through
   * storage, so an acknowledgement clears only the exact revision it was
   * asked from, never a later draft retyped to the same text.
   */
  revision?: string;
}
/** A draft edit: the next envelope, with an identity of its own. */
function revised(draft: ProjectRoomDraft): ProjectRoomDraft {
  return { ...draft, revision: randomCorrelationId() };
}
const EMPTY_PROJECT_DRAFT: ProjectRoomDraft = { text: '' };
/** Stop and Retry for the Agent request this reader's composer tracks. */
interface ProjectRoomAgentControl {
  cancel(requestId: string): void;
  retry(requestId: string): void;
}
/** Why a request ended without an answer, in the reader's words (#4800). */
const AGENT_FAILURES: Record<
  NonNullable<ProjectRoomAgentActivity['failure']>,
  string
> = {
  agent_unavailable: 'The Agent was unavailable.',
  launch_uncertain: 'It may not have started.',
  execution_failed: 'It stopped with an error.',
  publication_failed: 'Its answer could not be posted.',
};
/** A request's phase from its record alone; none once its answer is posted. */
function agentPhase(
  request: ProjectRoomAgentActivity,
): RoomAgentPhase | undefined {
  if (request.state === 'published') return undefined;
  if (request.state === 'cancelled') return 'stopped';
  if (request.failure || request.state === 'uncertain') return 'failed';
  return request.state === 'reserved' ? 'starting' : 'working';
}
/** `research-bot` → "Research bot": an Agent with no message here yet. */
function agentLabel(agentId: string) {
  const words = agentId.replace(/[-_]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : agentId;
}
/** The `mentions` field for a send or an edit, when it names anyone. */
function withMentions(
  text: string,
  people: readonly RoomMentionPerson[] | undefined,
) {
  const mentions = roomMentionsIn(text, people);
  return mentions ? { mentions } : {};
}
const PROJECT_DRAFT_CODEC = {
  encode: (draft: ProjectRoomDraft) => JSON.stringify(draft),
  decode(raw: string): ProjectRoomDraft | undefined {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return undefined;
    const draft = value as Record<string, unknown>;
    if (typeof draft.text !== 'string') return undefined;
    const recipient = draft.recipient as Record<string, unknown> | undefined;
    return {
      text: draft.text,
      ...(typeof draft.replyTo === 'string' && isProjectRoomUuid(draft.replyTo)
        ? { replyTo: draft.replyTo }
        : {}),
      ...(recipient &&
      typeof recipient.id === 'string' &&
      typeof recipient.name === 'string' &&
      recipient.id.length > 0 &&
      recipient.id.length <= 256
        ? { recipient: { id: recipient.id, name: recipient.name } }
        : {}),
      ...(Array.isArray(draft.people)
        ? {
            people: draft.people
              .filter(
                (person): person is RoomMentionPerson =>
                  !!person &&
                  typeof person.id === 'string' &&
                  typeof person.name === 'string' &&
                  person.id.length > 0 &&
                  person.id.length <= 2048 &&
                  person.name.length > 0 &&
                  person.name.length <= 80,
              )
              .slice(0, 32),
          }
        : {}),
      ...(typeof draft.revision === 'string' &&
      draft.revision.length > 0 &&
      draft.revision.length <= 64
        ? { revision: draft.revision }
        : {}),
    };
  },
  isEmpty: (draft: ProjectRoomDraft) =>
    !draft.text && !draft.replyTo && !draft.recipient,
  join: joinProjectDrafts,
};
/** A person's own message being edited in the composer (#4797). */
interface ProjectRoomEdit {
  messageId: string;
  /** The text the edit started from; saving it unchanged is a no-op. */
  original: string;
  text: string;
  /** Files stay on the message, so its text may be emptied. */
  hasFiles: boolean;
  /** Who the message names; an edit keeps those still written (#4799). */
  people: RoomMentionPerson[];
}
/** What a refused reaction, edit or delete tells the person. */
function messageActionFailure(error: unknown, action: string) {
  const code = error instanceof StationHttpError ? error.code : undefined;
  if (code === 'project_room_capacity')
    return action === 'react'
      ? 'This message has all the reactions it can hold.'
      : 'This message cannot be edited again.';
  if (code === PROJECT_ROOM_FORBIDDEN_CODE)
    return 'You can change only your own messages.';
  if (code === 'project_room_conflict')
    return 'That message changed. The conversation has been refreshed.';
  return action === 'react'
    ? 'The reaction was not saved. Try again.'
    : action === 'edit'
      ? 'The edit was not saved. Your text is still in the composer.'
      : 'The message was not deleted. Try again.';
}
/** Both messages stay; the later one's reply target and Agent win. */
function joinProjectDrafts(earlier: ProjectRoomDraft, later: ProjectRoomDraft) {
  const people = [...(earlier.people ?? []), ...(later.people ?? [])];
  return revised({
    ...earlier,
    ...later,
    text: joinDraftText(earlier.text, later.text),
    ...(people.length ? { people } : {}),
  });
}
/** An open thread's own draft key: its channel's draft key plus the root. */
function threadDraftKey(key: string | undefined, root: string | undefined) {
  if (!key || !root) return key;
  return JSON.stringify([...(JSON.parse(key) as string[]), 'thread', root]);
}
type Update<T> = T | ((current: T) => T);
function apply<T>(update: Update<T>, current: T): T {
  return typeof update === 'function'
    ? (update as (current: T) => T)(current)
    : update;
}

function ProjectRoomSession({
  slug,
  projectId,
  folder,
  requestScope,
  variant = 'full',
  onOpenRoom,
  storageKey,
  draftKey,
  channelId,
  onSelectChannel,
  thread,
  screen,
  routeChannel,
}: ProjectRoomProps & {
  storageKey: string;
  draftKey: string | undefined;
  /** The channel on screen; absent is the Project's default channel. */
  channelId: string | undefined;
  onSelectChannel(channelId: string | undefined): void;
}) {
  const editorId = useId();
  const composer = useRef<HTMLTextAreaElement>(null);
  const section = useRef<HTMLElement>(null);
  const compact = useIsMobile();
  // Where this room's section last settled on this device and at this width
  // (lib/settled-height.ts): the loading room holds that height, because an
  // unopened room is one line and an open one its latest messages, and a
  // placeholder sized for either moved the page under it for the other.
  const heightId = `project-room:${projectId}:${channelId ?? 'default'}:${variant}:${compact ? 'compact' : 'wide'}`;
  const reservedHeight = settledHeight(heightId);
  const recordHeight = useSettledHeightRef(heightId);
  const mainSectionRef = useCallback(
    (element: HTMLElement | null) => {
      section.current = element;
      return recordHeight(element);
    },
    [recordHeight],
  );
  const profiles = useSurfaceVisibilityFlags().has('task-collaboration');
  const room = useProjectRoom(requestScope, slug, projectId, channelId);
  const [standbyReserved, setStandbyReserved] = useState(false);
  const channels = useProjectRoomChannels(requestScope, slug, projectId);
  // #5063: `#general` (the default channel) has the Project's coordinator.
  const coordinatorOn = useRoomCoordinatorEnabled(channelId === undefined);
  // Current names by person id (#4799): the `@` list, and how every
  // mention renders, so a rename shows on old messages too.
  const members = useProjectRoomMembers(
    requestScope,
    slug,
    projectId,
    channelId,
    room.live && !!room.discovery.data && !room.stopped,
  );
  const memberNames = useMemo(
    () =>
      new Map(
        (members.data ?? []).map((member) => [member.id, member.displayName]),
      ),
    [members.data],
  );
  const selfId = room.discovery.data?.actor.id;
  const people = useMemo(
    () => ({ nameOf: (id: string) => memberNames.get(id), selfId }),
    [memberNames, selfId],
  );
  // A notification opens the exact message (#4799): `?message=` names it.
  const search = useProjectSearch();
  const focusMessage = useMemo(() => {
    const value = new URLSearchParams(search).get('message');
    return value && isProjectRoomUuid(value) ? value : undefined;
  }, [search]);
  // Stop and Retry act through the composer's Agent request owner, for the
  // request it tracks for this reader (#4800).
  const agentControl = useRef<ProjectRoomAgentControl>(null);
  const [trackedRequest, setTrackedRequest] = useState<string>();
  const channel = currentProjectRoomChannel(channels.list.data, channelId);
  const channelName = channel?.name ?? PROJECT_ROOM_DEFAULT_CHANNEL_NAME;
  const archived = !!channel?.archivedAt;
  const discovered = room.discovery.data;
  // An archived channel serves history only: no composer, Agent asks or notes.
  const view = useMemo(
    () =>
      discovered && archived
        ? {
            ...discovered,
            capabilities: {
              ...discovered.capabilities,
              discuss: false,
              edit: false,
              execute: false,
            },
          }
        : discovered,
    [discovered, archived],
  );
  // A channel that no longer exists for this Project, or a host that has no
  // channels at all, falls back to #general.
  const channelMissing =
    channelId !== undefined &&
    (channels.unsupported || (!!channels.list.data && !channel));
  useEffect(() => {
    if (channelMissing) onSelectChannel(undefined);
  }, [channelMissing, onSelectChannel]);
  const [tab, setTab] = useState<'conversation' | 'notes'>('conversation');
  const threadsOn = variant === 'full' && !!thread;
  const threadRoot = threadsOn ? thread?.rootId : undefined;
  // The room answers for whoever is signed in now, the page for whoever it was
  // opened for. When they differ, neither may see or change the other's words.
  const { observation, lastConfirmed } = useAuthorityPersistence();
  const pagePerson = (observation ?? lastConfirmed)?.principal.id;
  const actorId = view?.actor.id;
  const somebodyElse = !!actorId && !!pagePerson && pagePerson !== actorId;
  useLayoutEffect(() => {
    if (somebodyElse) raiseAccessDoubt();
  }, [somebodyElse]);
  // Text, reply target and Agent recipient are restored together; the
  // recipient is revalidated against the live catalog before it is used. An
  // open thread keeps its own draft, so unsent text never moves between a
  // thread and its channel and never changes destination (#4855).
  const ownDraftKey = threadDraftKey(draftKey, threadRoot);
  const [draft, setDraft] = useRoomDraftValue(
    somebodyElse ? undefined : ownDraftKey,
    EMPTY_PROJECT_DRAFT,
    PROJECT_DRAFT_CODEC,
  );
  const { text, replyTo, recipient } = draft;
  const setText = useCallback(
    (update: Update<string>) =>
      setDraft((current) =>
        revised({ ...current, text: apply(update, current.text) }),
      ),
    [setDraft],
  );
  const setReplyTo = useCallback(
    (update: Update<string | undefined>) =>
      setDraft(({ replyTo: previous, ...rest }) => {
        const next = apply(update, previous);
        return revised(next ? { ...rest, replyTo: next } : rest);
      }),
    [setDraft],
  );
  // Clears the whole envelope only if it is still the revision that was
  // asked; any edit since (text, recipient or reply) keeps the newer draft
  // intact (#4810 delta 1), even one retyped to the same text (#4855). The
  // revision's identity survives storage, so it also holds when a late
  // acknowledgement lands after the reader left this draft's thread or
  // channel and the setter reads that draft back (`useRoomDraftValue`).
  const clearDraftIfCurrent = useCallback(
    (asked: ProjectRoomDraft) =>
      setDraft((current) =>
        current === asked ||
        (asked.revision !== undefined && current.revision === asked.revision)
          ? EMPTY_PROJECT_DRAFT
          : current,
      ),
    [setDraft],
  );
  const setRecipient = useCallback(
    (update: Update<ProjectRoomDraft['recipient']>) =>
      setDraft(({ recipient: previous, ...rest }) => {
        const next = apply(update, previous);
        return revised(next ? { ...rest, recipient: next } : rest);
      }),
    [setDraft],
  );
  const setPeople = useCallback(
    (update: Update<RoomMentionPerson[] | undefined>) =>
      setDraft(({ people: previous, ...rest }) => {
        const next = apply(update, previous);
        return revised(next?.length ? { ...rest, people: next } : rest);
      }),
    [setDraft],
  );
  // A draft stored before revisions existed loads without one. Give it a
  // fresh revision and persist it before it can be asked, so a late
  // acknowledgement can still clear exactly that draft (#4855); the
  // comparison itself stays identity-only.
  const unrevised = !draft.revision && !PROJECT_DRAFT_CODEC.isEmpty(draft);
  useEffect(() => {
    if (!unrevised) return;
    setDraft((current) =>
      current.revision || PROJECT_DRAFT_CODEC.isEmpty(current)
        ? current
        : revised(current),
    );
  }, [unrevised, setDraft]);
  const { apiBase } = requestScope;
  const unsent = useUnsentChannelMessages({
    partition: somebodyElse
      ? undefined
      : (requestScope.draftRecoveryKey ?? requestScope.authorityKey),
    project: projectId,
    old: useMemo(
      () => (actorId ? { apiBase, slug, actorId } : undefined),
      [apiBase, slug, actorId],
    ),
  });
  const [notice, setNotice] = useState('');
  const [noteDraft, setNoteDraft] = useState<{
    markdown: string;
    revision: number;
    sourceMessageIds: string[];
  }>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Reactions, edits, deletes and files (#4796, #4797, #4812) need a host
  // that serves them; an older one keeps the room as it was. Only an open
  // room asks: one that is missing or unavailable has nothing to act on.
  const messageActions = useProjectRoomMessageActions(
    requestScope.apiBase,
    !!view,
  );
  const [editing, setEditing] = useState<ProjectRoomEdit>();
  const [picker, setPicker] = useState<string>();
  const [reactionsFor, setReactionsFor] = useState<string>();
  const [deleting, setDeleting] = useState<string>();
  const popoverAnchor = useRef<HTMLElement | null>(null);
  const roomIdForFiles = view?.roomId;
  const actorForFiles = view?.actor.id;
  const roomStopped = useRef(room.stopped);
  roomStopped.current = room.stopped;
  const fileTarget = useMemo(
    () =>
      messageActions && roomIdForFiles && actorForFiles
        ? {
            owner: [
              requestScope.apiBase,
              requestScope.authorityKey,
              projectId,
              roomIdForFiles,
              actorForFiles,
            ],
            label: 'Room',
            isCurrent: () => !roomStopped.current,
            upload: (
              attachments: Parameters<
                typeof uploadProjectRoomAttachments
              >[2]['attachments'],
            ) =>
              uploadProjectRoomAttachments(
                requestScope,
                slug,
                {
                  expectedRoomId: roomIdForFiles,
                  expectedProjectId: projectId,
                  expectedActorId: actorForFiles,
                  attachments,
                },
                channelId,
              ),
          }
        : undefined,
    [
      messageActions,
      roomIdForFiles,
      actorForFiles,
      requestScope,
      projectId,
      slug,
      channelId,
    ],
  );
  // Staged files go where the draft goes: a thread and its channel each keep
  // their own, so a file chosen in a thread never rides a channel send.
  const files = useRoomAttachments(
    fileTarget,
    () => setNotice(''),
    JSON.stringify([channelId ?? null, threadRoot ?? null]),
  );
  const fileSource = useMemo<RoomAttachmentSource>(
    () => ({
      key: [
        'project',
        requestScope.apiBase,
        requestScope.authorityKey,
        projectId,
        roomIdForFiles,
      ],
      enabled: !!roomIdForFiles,
      isCurrent: () => !roomStopped.current,
      load: (attachment, signal) =>
        fetchProjectRoomAttachment(
          requestScope,
          slug,
          attachment.id,
          channelId,
          signal,
        ),
    }),
    [requestScope, projectId, roomIdForFiles, slug, channelId],
  );
  // Starting an edit puts the caret at the end of the message's text.
  const editingId = editing?.messageId;
  useEffect(() => {
    const field = composer.current;
    if (!editingId || !field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editingId]);
  // An edit belongs to the conversation it started in; leaving that thread
  // or channel ends it, as it would a reply.
  useEffect(() => {
    void threadRoot;
    void channelId;
    setEditing(undefined);
  }, [threadRoot, channelId]);
  const keyboardOpen = useMobileVisualViewport().bottomInset > 0;
  useFillPageHeight(
    section,
    variant === 'full' && !!view,
    compact && keyboardOpen,
  );
  // Words whose writer is not confirmed are only in this page's memory, so a
  // reload asks first. Moving around the app keeps them.
  const onlyOnPage = !!text && draftAwaitsPerson(draftKey);
  useEffect(() => {
    if (!onlyOnPage) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [onlyOnPage]);
  // The message draft is kept per room (`useRoomDraft`), so leaving only
  // asks about what would be lost: a notes draft.
  const { guard, DiscardModal } = useUnsavedGuard(!!noteDraft, () => {
    setNoteDraft(undefined);
    return true;
  });
  // Switching channels is a local state change, so it asks through the same
  // guard when a notes draft would be left behind.
  const phone = variant === 'full' && screen ? screen : undefined;
  /** The phone's bar (#4795): back, then the channel; `extra` adds faces and commands. */
  const screenBar = (
    extra?: Partial<ChannelScreen>,
  ): ChannelScreen | undefined =>
    phone
      ? {
          backLabel: phone.backLabel,
          onBack: phone.onBack,
          actions: [],
          ...extra,
        }
      : undefined;
  const channelHeader = (bar = screenBar()) => (
    <div className="project-room__title">
      <ProjectRoomChannelHeader
        channels={channels}
        current={channel}
        canEdit={!!discovered?.capabilities.edit}
        guards={
          discovered
            ? {
                expectedProjectId: projectId,
                expectedActorId: discovered.actor.id,
              }
            : undefined
        }
        // A route-owned switch is a navigation, which asks the same guard
        // once; a remembered one is local state and asks here.
        onSelect={(next) =>
          routeChannel
            ? onSelectChannel(next)
            : guard(() => onSelectChannel(next))
        }
        projectSlug={slug}
        screen={bar}
      />
    </div>
  );
  // Its content is hidden already. The draft stays under its writer, whom alone
  // it is offered to: the refusal may be about somebody else who signed in here.
  useEffect(() => {
    if (!room.stopped) return;
    setNoteDraft(undefined);
    setEditing(undefined);
    try {
      sessionStorage.removeItem(`${storageKey}:agent`);
    } catch {
      /* Content is already hidden and sending stopped. */
    }
  }, [room.stopped, storageKey]);
  useEffect(() => {
    if (view && (!view.capabilities.discuss || !view.capabilities.execute)) {
      try {
        sessionStorage.removeItem(`${storageKey}:agent`);
      } catch {
        /* Agent controls are already unavailable. */
      }
    }
  }, [view, storageKey]);
  const discoveredActor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!actorId) return;
    if (discoveredActor.current && discoveredActor.current !== actorId) {
      setNoteDraft(undefined);
      setEditing(undefined);
      try {
        sessionStorage.removeItem(`${storageKey}:agent`);
      } catch {
        /* The Agent request is gone from the page either way. */
      }
    }
    discoveredActor.current = actorId;
  }, [actorId, storageKey]);
  const shownRoomId = room.stopped ? undefined : view?.roomId;
  const liveReads = room.history.data?.pages ?? [];
  const fetchedMessages = liveReads.flatMap((page) => page.messages);
  // Asked when the room changes (a live event or a mutation), for the rows
  // shown at the last render.
  const olderShown = useRef<{ after: number; end: number }>(undefined);
  const reread = useProjectRoomRetainedHistory(
    requestScope,
    slug,
    projectId,
    channelId,
    shownRoomId,
    () => olderShown.current,
  );
  // Rows that just left the live windows are read again at once.
  const [leftSpan, setLeftSpan] = useState<{ after: number; end: number }>();
  const recheck = useProjectRoomHistorySpan(
    requestScope,
    slug,
    projectId,
    channelId,
    shownRoomId,
    leftSpan,
  );
  const {
    messages,
    unloaded: earlierUnloaded,
    left,
    acknowledgeUnloaded,
  } = useRoomMessages(shownRoomId, liveReads, reread.data, recheck.data);
  olderShown.current = retainedSpan(messages, fetchedMessages);
  const leftAfter = left?.after;
  const leftEnd = left?.end;
  useEffect(() => {
    if (leftAfter === undefined || leftEnd === undefined) return;
    setLeftSpan({ after: leftAfter, end: leftEnd });
  }, [leftAfter, leftEnd]);
  // Every send and Agent ask from an open thread replies to its root, read
  // from the route on each send rather than kept in the draft (#4795).
  const replyTarget = threadRoot ?? replyTo;
  // Marks read only what the channel has shown (#3075, #4794): the newest
  // message of a history read that succeeded. Room seqs count messages, so
  // that is the version on screen. A held or failed read, or a thread
  // showing part of the channel, acknowledges nothing.
  const shownThrough = room.history.isSuccess
    ? room.history.data?.pages[0]?.messages.at(-1)?.seq
    : undefined;
  useMarkRoomRead(
    view
      ? { kind: 'project-room', projectSlug: slug, roomId: view.roomId }
      : undefined,
    shownThrough,
    variant === 'full' &&
      tab === 'conversation' &&
      !threadRoot &&
      !room.stopped,
  );
  // A thread link can name a root older than the newest window: page back
  // to it, within the windows a room keeps loaded.
  const historyPages = room.history.data?.pages.length ?? 0;
  const threadRootLoaded =
    !!threadRoot &&
    messages.some((message) => message.messageId === threadRoot);
  const threadBeyondWindow =
    !!threadRoot &&
    !threadRootLoaded &&
    !!room.history.hasNextPage &&
    historyPages >= PROJECT_ROOM_HISTORY_MAX_PAGES;
  // Paging back stops where the seek does: a page past the bound would drop
  // the newest window while its rows stayed on screen with nothing to
  // refresh them. Both limits are said, never silent.
  const olderInHistory = variant === 'full' && !!room.history.hasNextPage;
  const olderLoadable =
    olderInHistory && historyPages < PROJECT_ROOM_HISTORY_MAX_PAGES;
  const olderNote =
    olderInHistory && !olderLoadable
      ? `This view keeps the latest ${PROJECT_ROOM_RETAINED_REREAD_MESSAGES} messages.`
      : earlierUnloaded && olderLoadable
        ? 'Earlier messages were unloaded to keep this view current.'
        : undefined;
  const awaitingThreadRoot =
    !!threadRoot &&
    !threadRootLoaded &&
    !!room.history.hasNextPage &&
    historyPages < PROJECT_ROOM_HISTORY_MAX_PAGES;
  // A notification's message (#4799) is sought the same way, within the
  // same bound.
  const focusLoaded =
    !!focusMessage &&
    messages.some((message) => message.messageId === focusMessage);
  const awaitingFocus =
    !!focusMessage &&
    !focusLoaded &&
    room.history.isSuccess &&
    !!room.history.hasNextPage &&
    historyPages < PROJECT_ROOM_HISTORY_MAX_PAGES;
  // A reply opens in its thread, where it is shown.
  const focusRoot = focusLoaded
    ? messages.find((message) => message.messageId === focusMessage)?.replyTo
    : undefined;
  const openFocusThread = thread?.open;
  const focusThreadOpened = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!threadsOn || !focusRoot || !focusMessage || !openFocusThread) return;
    if (focusThreadOpened.current === focusMessage) return;
    focusThreadOpened.current = focusMessage;
    let root = focusRoot;
    const parents = new Map(messages.map((m) => [m.messageId, m.replyTo]));
    for (let depth = 0; depth < 32; depth += 1) {
      const parent = parents.get(root);
      if (!parent || !parents.has(parent)) break;
      root = parent;
    }
    if (threadRoot !== root) openFocusThread(root);
  }, [
    threadsOn,
    focusRoot,
    focusMessage,
    openFocusThread,
    messages,
    threadRoot,
  ]);
  // While the root is missing, the query is idle and successful, a next
  // cursor exists and the bound allows, fetch the next window. Progress is
  // read from the history result itself (how many windows are loaded and the
  // oldest cursor), plus a counter each fetch started here bumps when it
  // settles, so a page cancelled by a live refetch is re-checked too. Never a
  // clock: two reads can share a timestamp (#4855). `cancelRefetch: false`
  // joins a fetch already in flight rather than starting a second one.
  const {
    fetchNextPage,
    isFetching: historyFetching,
    isError: historyFailed,
  } = room.history;
  // The oldest loaded window's first message: moves with every older page.
  const oldestCursor = room.history.data?.pages.at(-1)?.messages[0]?.seq;
  const [seekSettled, setSeekSettled] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the loaded windows, the oldest cursor and each settled fetch re-check for the root.
  useEffect(() => {
    if (
      (!awaitingThreadRoot && !awaitingFocus) ||
      historyFetching ||
      historyFailed
    )
      return;
    void fetchNextPage({ cancelRefetch: false }).finally(() =>
      setSeekSettled((count) => count + 1),
    );
  }, [
    awaitingThreadRoot,
    awaitingFocus,
    historyFetching,
    historyFailed,
    historyPages,
    oldestCursor,
    seekSettled,
    fetchNextPage,
  ]);
  // A send whose acknowledgement was lost is settled once the room shows it.
  const arrived = useMemo(
    () =>
      new Set(messages.map((m) => JSON.stringify([m.actor.id, m.intentId]))),
    [messages],
  );
  // The default channel has one name here, whichever way it was opened.
  const unsentIn = channel?.isDefault ? undefined : channelId;
  const unsentHere = unsent.all.filter(
    (kept) =>
      kept.channelId === unsentIn &&
      !arrived.has(
        JSON.stringify([kept.message.expectedActorId, kept.message.intentId]),
      ),
  );
  // Their channel was deleted: #general is where its readers land.
  const unsentElsewhere =
    unsentIn === undefined && (channels.unsupported || channels.list.data)
      ? unsent.all.filter(
          (kept) =>
            kept.channelId &&
            !channels.list.data?.some(
              (known) => known.channelId === kept.channelId,
            ),
        )
      : [];
  const { all: allUnsent, drop: dropUnsent } = unsent;
  useEffect(() => {
    for (const kept of allUnsent)
      if (
        arrived.has(
          JSON.stringify([kept.message.expectedActorId, kept.message.intentId]),
        )
      )
        void dropUnsent(kept);
  }, [allUnsent, arrived, dropUnsent]);
  // One press sends once, and holds its box only until the message is kept.
  // The next one need not wait for Station's answer: they go one by one. A
  // file still uploading in a thread doesn't hold the channel's box, nor a
  // message that is sent again from its row.
  const pressed = useRef(new Set<string>());
  const [keepingIn, setKeepingIn] = useState<readonly string[]>([]);
  const keeping = keepingIn.includes(files.destination);
  // After the drawing that emptied the box.
  useEffect(() => {
    pressed.current = new Set(keepingIn);
  }, [keepingIn]);
  async function send(retry?: ProjectRoomMessageIntent) {
    const from = retry?.intentId ?? files.destination;
    if (!view || room.stopped || !unsent.ready || unrevised) return;
    if (pressed.current.has(from)) return;
    pressed.current.add(from);
    setKeepingIn((places) => [...places, from]);
    // Once only: by its second call another message may be under way there.
    let held = true;
    const free = () => {
      if (!held || !mounted.current) return;
      held = false;
      setKeepingIn((places) => places.filter((place) => place !== from));
    };
    try {
      await sendOne(view, free, retry);
    } finally {
      free();
    }
  }
  async function sendOne(
    view: ProjectRoomBrowserView,
    free: () => void,
    retry?: ProjectRoomMessageIntent,
  ) {
    // Files upload first; the message then names them by their stored ids.
    // The files are the ones staged where this send started, even if the
    // reader moves to another thread or channel before the upload finishes.
    const filesFor = files.destination;
    let attachments: ProjectRoomAttachment[] = [];
    if (!retry && files.files.length) {
      try {
        attachments = await files.prepare(filesFor);
      } catch (error) {
        // The room's file store is paused for repair (#4852): say so, and
        // that the text still sends without the files.
        const code = error instanceof StationHttpError ? error.code : undefined;
        files.setError(
          code === PROJECT_ROOM_FILES_UNAVAILABLE_CODE
            ? 'Attachments are paused for now. Remove the files to send your message.'
            : code === PROJECT_ROOM_DISK_LOW_CODE
              ? 'The computer Station runs on is almost full, so the files weren’t added. Free up some space, or remove the files to send your message.'
              : 'The files were not uploaded. Try sending again.',
          filesFor,
        );
        return;
      }
      if (!mounted.current) return;
    }
    const input = retry ?? {
      expectedRoomId: view.roomId,
      expectedProjectId: projectId,
      expectedActorId: view.actor.id,
      intentId: randomCorrelationId(),
      text,
      ...(replyTarget ? { replyTo: replyTarget } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...withMentions(text, draft.people),
    };
    setNotice('');
    await unsent.send(
      {
        projectId,
        slug,
        message: input,
        channelName,
        ...(unsentIn ? { channelId: unsentIn } : {}),
      },
      (message) => room.send.mutateAsync(message),
      () => {
        free();
        if (retry || !mounted.current) return;
        // The message now lives in the conversation as a pending row. What was
        // typed while its files uploaded is the next one's.
        setText((current) =>
          current.startsWith(text) ? current.slice(text.length) : current,
        );
        setPeople(undefined);
        // One that was chosen meanwhile is the next one's, too.
        setReplyTo((current) => (current === replyTo ? undefined : current));
        room.notifyTyping(false);
        files.clear(filesFor);
      },
    );
  }
  function discardUnsent(kept: UnsentChannelMessage) {
    void unsent.drop(kept);
    const { text: words, replyTo: target } = kept.message;
    // Nothing typed is lost: an empty composer takes the text back.
    setText((current) => current || words);
    // An open thread's root comes from the route; only a channel reply is
    // restored to the draft.
    setReplyTo(
      (current) => current ?? (target === threadRoot ? undefined : target),
    );
  }
  async function saveNote() {
    if (!view || !noteDraft) return;
    try {
      await room.note.mutateAsync({
        expectedRoomId: view.roomId,
        expectedProjectId: projectId,
        expectedActorId: view.actor.id,
        expectedRevision: noteDraft.revision,
        markdown: noteDraft.markdown,
        sourceMessageIds: noteDraft.sourceMessageIds,
      });
      if (mounted.current) {
        setNoteDraft(undefined);
        setNotice('Notes saved.');
      }
    } catch {
      if (!mounted.current) return;
      setNotice(
        'Notes were not saved. Reload the current notes and compare your draft before saving again.',
      );
      void room.discovery.refetch();
    }
  }
  const roomClass = `project-room${phone ? ' project-room--screen' : ''}`;
  // Where the channel can't show them, their author still finds the words.
  const unsentNotes = (messages: readonly UnsentChannelMessage[]) => (
    <UnsentChannelNotes messages={messages} onDiscard={unsent.drop} />
  );
  if (room.stopped)
    return (
      <section className={roomClass} aria-label="Project room">
        {phone && channelHeader()}
        <p role="status">
          Room access changed. Check access to continue.
          {roomDraftIsSaved(ownDraftKey, PROJECT_DRAFT_CODEC.encode(draft)) &&
            ' Your draft is kept in this tab for you.'}
        </p>
        <Button onClick={room.recover}>Check access</Button>
        {unsentNotes(unsentHere)}
      </section>
    );
  // A refresh after takeover clears the original 404 while the room loads.
  const unopened =
    room.unprovisioned || (standbyReserved && room.discovery.isPending);
  const standbySetup = variant === 'full' && (
    <RoomStandbySetup
      requestScope={requestScope}
      slug={slug}
      projectId={projectId}
      empty={unopened}
      onReservedChange={setStandbyReserved}
    />
  );
  if (unopened)
    return (
      <section
        ref={recordHeight}
        className={roomClass}
        aria-label="Project room"
      >
        {channelHeader()}
        {standbySetup}
        {!standbyReserved && room.initialize.isError && (
          <p role="alert">
            Opening was not confirmed. Check access, then try again.
          </p>
        )}
        {!standbyReserved && (
          <Empty
            variant="compact"
            label="The room has not been opened yet."
            action={
              <Button
                pending={room.initialize.isPending}
                pendingLabel="Open room"
                onClick={() => room.initialize.mutate()}
              >
                Open room
              </Button>
            }
          />
        )}
      </section>
    );
  // The Project is not on this Station (#4855): not an outage, so no retry.
  if (room.projectMissing)
    return (
      <section className={roomClass} aria-label="Project room">
        {phone && channelHeader()}
        <Empty variant="compact" label="This Project isn't on this Station." />
        {unsentNotes(unsent.all)}
      </section>
    );
  const followControl = view && variant === 'full' && !room.stopped && (
    <RoomFollow
      key="room-follow"
      lastSeq={room.lastSeq}
      view={view}
      requestScope={requestScope}
      channelId={channelId}
      threadId={threadRoot}
      busy={
        !!(
          unsentHere.length ||
          noteDraft ||
          editing ||
          trackedRequest ||
          room.send.isPending ||
          room.note.isPending ||
          files.files.length ||
          !PROJECT_DRAFT_CODEC.isEmpty(draft)
        )
      }
    />
  );
  // A room already on screen stays there, draft and all, through an outage.
  // Only an answer about the room itself (gone, or no longer readable) ends it.
  const outage = !!view && isRoomOutage(room.discovery.error);
  if (room.discovery.isError && !outage)
    return (
      <section className={roomClass} aria-label="Project room">
        {phone && channelHeader()}
        {isUnfinishedProject(room.discovery.error) ? (
          <UnfinishedProjectSetup
            scope={requestScope}
            slug={slug}
            folder={folder}
            onFinished={room.recover}
          />
        ) : (
          <ErrorState
            variant="compact"
            title="Room unavailable. Check your connection and Project access."
            action={
              <Button
                onClick={
                  view ? () => void room.discovery.refetch() : room.recover
                }
              >
                Retry
              </Button>
            }
          />
        )}
        {unsentNotes(unsentHere)}
        {followControl}
      </section>
    );
  // Every settled room (opened or not) shows its channel header, so the
  // loading one does too: a header that arrived with the room moved the
  // section and everything under it.
  if (!view)
    return (
      <section
        className={roomClass}
        aria-label="Project room"
        style={
          reservedHeight === undefined
            ? undefined
            : { height: reservedHeight, overflow: 'hidden' }
        }
      >
        {channelHeader()}
        <SkeletonBlock count={2} label="Loading room" />
      </section>
    );
  const byId = new Map(messages.map((message) => [message.messageId, message]));
  /** A reply's thread is its earliest loaded ancestor (#4795). */
  const rootOf = (messageId: string) => {
    let id = messageId;
    for (let depth = 0; depth < 32; depth += 1) {
      const parent = byId.get(id)?.replyTo;
      if (!parent || !byId.has(parent)) break;
      id = parent;
    }
    return id;
  };
  // With threads on, a reply whose root is loaded lives in that root's
  // thread; one whose root is not loaded stays inline, quoting it.
  const repliesByRoot = new Map<string, RoomMessage[]>();
  if (threadsOn)
    for (const message of messages) {
      if (!message.replyTo || !byId.has(message.replyTo)) continue;
      const root = rootOf(message.messageId);
      repliesByRoot.set(root, [...(repliesByRoot.get(root) ?? []), message]);
    }
  const threaded = new Set(
    [...repliesByRoot.values()].flat().map((message) => message.messageId),
  );
  const openThread = threadRoot ? byId.get(threadRoot) : undefined;
  const channelMessages = threadsOn
    ? messages.filter((message) => !threaded.has(message.messageId))
    : messages;
  const visibleMessages =
    variant === 'preview' ? channelMessages.slice(-5) : channelMessages;
  const participants = [
    ...new Map(
      view.presence
        .filter((p) => Date.parse(p.expiresAt) > Date.now())
        .map((p) => [p.actor.id, p.actor]),
    ).values(),
  ];
  const noteText = noteDraft?.markdown ?? view.note?.markdown ?? '';
  const authorOf = (messageId?: string) =>
    messages.find((message) => message.messageId === messageId)?.actor
      .displayName ?? 'an earlier message';
  const replyContext = (messageId: string) => (
    <span className="project-room__reply">
      <ReturnGlyph /> Replying to <strong>{authorOf(messageId)}</strong>
    </span>
  );
  const me = view.actor;
  const guards = {
    expectedRoomId: view.roomId,
    expectedProjectId: projectId,
    expectedActorId: me.id,
  };
  const coordinatorPorts: RoomCoordinatorPorts | undefined = coordinatorOn
    ? {
        requestScope,
        slug,
        guards,
        canStart: view.capabilities.execute,
      }
    : undefined;
  // Reacting, editing and deleting need the host's support and discuss.
  const canAct = messageActions && view.capabilities.discuss;
  /** A person's own message that still stands; Agent messages never are. */
  const isOwn = (message: RoomMessage) =>
    message.actor.kind === 'person' &&
    message.actor.id === me.id &&
    !message.deletedAt;
  const reactionViews = (message: RoomMessage): RoomReactionView[] =>
    (message.reactions ?? []).map((reaction) => ({
      emoji: reaction.emoji,
      mine: reaction.actors.some(
        (actor) => actor.id === me.id && actor.kind === me.kind,
      ),
      names: reaction.actors.map((actor) =>
        actor.id === me.id && actor.kind === me.kind
          ? 'You'
          : actor.displayName,
      ),
    }));
  const react = (messageId: string, emoji: string, reacted: boolean) =>
    room.react.mutate(
      { target: { ...guards, messageId }, emoji, reacted },
      {
        onError: (error) => {
          if (mounted.current) setNotice(messageActionFailure(error, 'react'));
        },
      },
    );
  const openPopover = (
    open: (messageId: string) => void,
    messageId: string,
    anchor: HTMLElement,
  ) => {
    popoverAnchor.current = anchor;
    open(messageId);
  };
  const startEdit = (message: RoomMessage) => {
    setNotice('');
    setEditing({
      messageId: message.messageId,
      original: message.text,
      text: message.text,
      hasFiles: !!message.attachments?.length,
      people: (message.mentions ?? []).map((mention) => ({
        id: mention.actorId,
        name: mention.display,
      })),
    });
  };
  async function saveEdit() {
    if (!editing || room.edit.isPending) return;
    const current = editing;
    if (current.text === current.original) {
      setEditing(undefined);
      return;
    }
    try {
      await room.edit.mutateAsync({
        target: { ...guards, messageId: current.messageId },
        intentId: randomCorrelationId(),
        text: current.text,
        ...withMentions(current.text, current.people),
      });
      if (mounted.current)
        setEditing((value) =>
          value?.messageId === current.messageId ? undefined : value,
        );
    } catch (error) {
      if (mounted.current) setNotice(messageActionFailure(error, 'edit'));
    }
  }
  async function confirmDelete() {
    const messageId = deleting;
    if (!messageId || room.remove.isPending) return;
    try {
      await room.remove.mutateAsync({
        target: { ...guards, messageId },
        intentId: randomCorrelationId(),
      });
      if (!mounted.current) return;
      setEditing((value) =>
        value?.messageId === messageId ? undefined : value,
      );
    } catch (error) {
      if (mounted.current) setNotice(messageActionFailure(error, 'delete'));
    } finally {
      if (mounted.current) setDeleting(undefined);
    }
  }
  // Agent requests from their records (#4800): working ones, and one that
  // ended without an answer until the conversation moves past it.
  const agentName = (agentId: string) =>
    [...messages]
      .reverse()
      .find(
        (message) =>
          message.actor.kind === 'agent' && message.actor.id === agentId,
      )?.actor.displayName ?? agentLabel(agentId);
  const working = workingProjectRoomAgents(room.agents);
  const workingIn = new Map<string, string>();
  if (threadsOn)
    for (const request of working)
      if (request.replyTo && byId.has(request.replyTo))
        workingIn.set(rootOf(request.replyTo), agentName(request.agentId));
  const agentRows = (root: string | undefined) => {
    const shown = root
      ? [byId.get(root), ...(repliesByRoot.get(root) ?? [])]
      : channelMessages;
    const lastAt = Date.parse(shown.at(-1)?.createdAt ?? '') || 0;
    return room.agents
      .filter((request) => {
        const inThread =
          threadsOn && request.replyTo && byId.has(request.replyTo)
            ? rootOf(request.replyTo)
            : undefined;
        if (inThread !== root) return false;
        const phase = agentPhase(request);
        if (!phase) return false;
        // An ending stays in view until someone posts after it.
        return (
          phase === 'starting' ||
          phase === 'working' ||
          Date.parse(request.updatedAt) >= lastAt
        );
      })
      .slice(0, 3)
      .map((request) => {
        const phase = agentPhase(request)!;
        const mine =
          request.actor.id === view.actor.id &&
          trackedRequest === request.requestId &&
          view.capabilities.execute;
        return (
          <RoomAgentActivity
            key={request.requestId}
            agent={agentName(request.agentId)}
            phase={phase}
            detail={
              request.failure ? AGENT_FAILURES[request.failure] : undefined
            }
            askedBy={
              request.actor.id === view.actor.id
                ? 'you'
                : (memberNames.get(request.actor.id) ??
                  request.actor.displayName)
            }
            at={request.createdAt}
            onStop={
              mine
                ? () => agentControl.current?.cancel(request.requestId)
                : undefined
            }
            onRetry={
              mine
                ? () => agentControl.current?.retry(request.requestId)
                : undefined
            }
          />
        );
      });
  };
  const toRow = (
    message: RoomMessage,
    inThread = false,
  ): RoomConversationRow => {
    const replies = inThread
      ? []
      : (repliesByRoot.get(message.messageId) ?? []);
    const repliers = [
      ...new Map(
        replies.map((reply) => [
          reply.actor.id,
          {
            key: reply.actor.id,
            label: reply.actor.displayName,
            agent: reply.actor.kind === 'agent',
          },
        ]),
      ).values(),
    ];
    const name = message.actor.displayName;
    const request =
      profiles && message.actor.kind === 'agent' && !message.deletedAt
        ? room.agents.find(
            (item) =>
              item.state === 'published' &&
              item.publishedMessageId === message.messageId &&
              item.agentId === message.actor.id,
          )
        : undefined;
    const reactions = reactionViews(message);
    const showReactions = (anchor: HTMLElement) =>
      openPopover(setReactionsFor, message.messageId, anchor);
    // With threads on, Reply from the channel opens the message's thread.
    const replyInThread = threadsOn && !inThread && !!thread;
    const reply = () => {
      if (replyInThread) {
        thread?.open(rootOf(message.messageId));
        return;
      }
      if (!inThread) setReplyTo(message.messageId);
      composer.current?.focus();
    };
    const replyLabel = replyInThread ? 'Reply in thread' : 'Reply';
    const live = view.capabilities.discuss && !message.deletedAt;
    return {
      id: message.messageId,
      kind: 'message',
      author: {
        id: message.actor.id,
        label: name,
        agent: message.actor.kind === 'agent',
        avatar: request && (
          <RoomAgentProfile
            name={name}
            scope={requestScope}
            projectSlug={slug}
            agentId={request.agentId}
            onMessage={() =>
              void messageProjectAgent(
                slug,
                request.agentId,
                () => !roomStopped.current,
              )
            }
            requestedBy={
              memberNames.get(request.actor.id) ?? request.actor.displayName
            }
          />
        ),
      },
      at: message.createdAt,
      reply: !inThread && !!message.replyTo,
      context:
        !inThread && message.replyTo
          ? replyContext(message.replyTo)
          : undefined,
      text: message.text,
      mentions: message.mentions,
      editedAt: message.editedAt,
      // A tombstone keeps its place, and its thread stays reachable below it.
      deleted: !!message.deletedAt,
      highlighted: editing?.messageId === message.messageId,
      own: message.actor.id === view.actor.id,
      attachments: (
        <>
          <RoomAttachmentList
            attachments={message.attachments}
            source={fileSource}
          />
          {/* #5063: a coordinator reply's suggested Tasks sit under it. */}
          {coordinatorPorts &&
            message.actor.kind === 'agent' &&
            !message.deletedAt && (
              <RoomCoordinatorCard
                messageId={message.messageId}
                ports={coordinatorPorts}
                answer={room.agents.find(
                  (request) =>
                    request.state === 'published' &&
                    request.actor.id === me.id &&
                    request.publishedMessageId === message.messageId &&
                    request.agentId === message.actor.id,
                )}
                answerText={message.text}
                agentName={name}
              />
            )}
        </>
      ),
      reactions: reactions.length ? (
        <RoomReactionBar
          reactions={reactions}
          disabled={!canAct}
          onToggle={(emoji, reacted) =>
            react(message.messageId, emoji, reacted)
          }
          onAdd={
            canAct
              ? (anchor) => openPopover(setPicker, message.messageId, anchor)
              : undefined
          }
          onShowWho={showReactions}
        />
      ) : undefined,
      // Touch and phones: the same actions as labelled menu rows (no
      // tooltips there), Delete last and destructive.
      menu: live
        ? [
            ...(canAct
              ? [
                  {
                    key: 'react',
                    label: 'React',
                    glyph: <ReactGlyph />,
                    onSelect: (trigger: HTMLElement) =>
                      openPopover(setPicker, message.messageId, trigger),
                  },
                ]
              : []),
            {
              key: 'reply',
              label: replyLabel,
              glyph: <ReturnGlyph />,
              onSelect: reply,
            },
            ...(canAct && isOwn(message)
              ? [
                  {
                    key: 'edit',
                    label: 'Edit',
                    glyph: <EditGlyph />,
                    onSelect: () => startEdit(message),
                  },
                  {
                    key: 'delete',
                    label: 'Delete',
                    glyph: <TrashGlyph />,
                    tone: 'danger' as const,
                    onSelect: () => setDeleting(message.messageId),
                  },
                ]
              : []),
            ...(reactions.length
              ? [
                  {
                    key: 'who-reacted',
                    label: 'Who reacted',
                    glyph: <PeopleGlyph />,
                    onSelect: (trigger: HTMLElement) => showReactions(trigger),
                  },
                ]
              : []),
          ]
        : undefined,
      footer:
        (replies.length || workingIn.has(message.messageId)) && thread ? (
          <RoomThreadSummary
            repliers={repliers}
            count={replies.length}
            lastAt={replies.at(-1)?.createdAt}
            working={workingIn.get(message.messageId)}
            onOpen={() => thread.open(message.messageId)}
          />
        ) : undefined,
      // Desktop: icon actions named by label and tooltip (#3045 keeps a row
      // to two labelled actions). A tombstone takes none.
      actions: live ? (
        <>
          {canAct && (
            <IconButton
              aria-label={`React to ${name}`}
              title="React"
              onClick={(event) =>
                openPopover(setPicker, message.messageId, event.currentTarget)
              }
            >
              <ReactGlyph />
            </IconButton>
          )}
          <IconButton
            aria-label={`Reply to ${name}`}
            title={replyLabel}
            onClick={reply}
          >
            <ReturnGlyph />
          </IconButton>
          {canAct && isOwn(message) && (
            <>
              <IconButton
                aria-label="Edit message"
                title="Edit"
                onClick={() => startEdit(message)}
              >
                <EditGlyph />
              </IconButton>
              <IconButton
                aria-label="Delete message"
                title="Delete"
                onClick={() => setDeleting(message.messageId)}
              >
                <TrashGlyph />
              </IconButton>
            </>
          )}
        </>
      ) : undefined,
    };
  };
  const isInThread = ({ message: { replyTo } }: UnsentChannelMessage) =>
    !!openThread &&
    threadsOn &&
    !!replyTo &&
    byId.has(replyTo) &&
    rootOf(replyTo) === threadRoot;
  const unsentRow = (
    kept: UnsentChannelMessage,
    inThread: boolean,
  ): RoomConversationRow => {
    const { message } = kept;
    const state = unsent.stateOf(kept);
    const onlyHere = unsent.isOnlyHere(kept);
    const mayWrite = view.capabilities.discuss;
    return {
      id: `proposal:${message.intentId}`,
      kind: 'message',
      author: {
        id: view.actor.id,
        label: view.actor.displayName,
        agent: view.actor.kind === 'agent',
      },
      reply: !inThread && !!message.replyTo,
      context:
        !inThread && message.replyTo
          ? replyContext(message.replyTo)
          : undefined,
      text: message.text,
      attachments: message.attachments?.length ? (
        <ul className="room-attachments" aria-label="Attached files">
          {message.attachments.map((file) => (
            <li key={file.id}>
              <span>{file.name}</span>
            </li>
          ))}
        </ul>
      ) : undefined,
      own: true,
      tone: state === 'failed' ? 'failed' : 'pending',
      footer:
        state === 'sending' ? (
          <span className="project-room__delivery">Sending…</span>
        ) : (
          <span
            className={`project-room__delivery${state === 'failed' ? ' project-room__delivery--failed' : ''}`}
          >
            <span>
              {state === 'waiting'
                ? 'Waiting for the connection. Goes by itself.'
                : unsentReason(kept, mayWrite)}
            </span>
            {state === 'failed' && mayWrite && (
              <Button
                variant="ghost"
                size="sm"
                aria-label="Retry same message"
                onClick={() => void send(message)}
              >
                Retry
              </Button>
            )}
            {!mayWrite && !onlyHere && <CopyWords text={message.text} />}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => discardUnsent(kept)}
            >
              Discard
            </Button>
            <OnlyKeptHere now={onlyHere} text={message.text} />
          </span>
        ),
    };
  };
  const rows: RoomConversationRow[] = visibleMessages.map((message) =>
    toRow(message),
  );
  for (const kept of unsentHere)
    if (!isInThread(kept)) rows.push(unsentRow(kept, false));
  const threadReplies = openThread
    ? (repliesByRoot.get(openThread.messageId) ?? [])
    : [];
  const threadRows: RoomConversationRow[] = openThread
    ? [
        toRow(openThread, true),
        // The root, then its replies under a quiet count.
        ...(threadReplies.length
          ? [
              {
                id: `thread-replies:${openThread.messageId}`,
                kind: 'system' as const,
                text: `${threadReplies.length} ${threadReplies.length === 1 ? 'reply' : 'replies'}`,
              },
            ]
          : []),
        ...threadReplies.map((message) => toRow(message, true)),
        ...unsentHere.filter(isInThread).map((kept) => unsentRow(kept, true)),
      ]
    : [];
  const shownMessages = openThread
    ? [openThread, ...threadReplies]
    : visibleMessages;
  const lastOwnMessage = [...shownMessages].reverse().find(isOwn);
  const channelAgentRows = agentRows(undefined);
  const threadAgentRows = threadRoot ? agentRows(threadRoot) : [];
  const typingLabel = roomTypingLabel(
    room.typing.map(
      (person) => memberNames.get(person.id) ?? person.displayName,
    ),
  );
  const leaveThread = () => thread?.open(undefined);
  // Still paging back to the linked root (or reading the first window).
  const threadLoading =
    !openThread &&
    !room.history.isError &&
    (room.history.isPending ||
      room.history.isFetchingNextPage ||
      awaitingThreadRoot);
  const faces = (
    <span className="project-room__faces" aria-hidden="true">
      {participants.slice(0, 3).map((actor) => (
        <RoomAvatar
          key={actor.id}
          name={actor.displayName}
          agent={actor.kind === 'agent'}
        />
      ))}
    </span>
  );
  const waitingDot = <ProjectWaitingOnYouDot slug={slug} />;
  return (
    <section
      ref={mainSectionRef}
      className={`project-room project-room--${variant}${compact ? ' project-room--compact' : ''}${phone ? ' project-room--screen' : ''}`}
      aria-label="Project room"
    >
      {phone ? (
        <header className="project-room__header project-room__header--screen">
          {channelHeader(
            screenBar({
              ...(threadRoot
                ? {
                    backLabel: `Back to #${channelName}`,
                    onBack: leaveThread,
                    heading: { title: 'Thread', subtitle: `#${channelName}` },
                  }
                : {}),
              trailing: (
                <>
                  {waitingDot}
                  {participants.length ? faces : null}
                </>
              ),
              actions: [
                tab === 'conversation'
                  ? {
                      key: 'notes',
                      label: 'Shared notes',
                      onSelect: () => guard(() => setTab('notes')),
                    }
                  : {
                      key: 'conversation',
                      label: 'Conversation',
                      onSelect: () => guard(() => setTab('conversation')),
                    },
              ],
            }),
          )}
        </header>
      ) : (
        <header className="project-room__header">
          {channelHeader()}
          {waitingDot}
          <div
            className="project-room__presence"
            role="status"
            aria-label="People here"
          >
            {participants.length ? (
              <>
                {faces}
                <span className="project-room__names">
                  {participants.map((actor) => actor.displayName).join(', ')}
                </span>
              </>
            ) : (
              <span className="project-room__names">Just you</span>
            )}
          </div>
          <nav className="project-room__tabs" aria-label="Room views">
            <Button
              size="sm"
              active={tab === 'conversation'}
              aria-pressed={tab === 'conversation'}
              onClick={() => guard(() => setTab('conversation'))}
            >
              Conversation
            </Button>
            <Button
              size="sm"
              active={tab === 'notes'}
              aria-pressed={tab === 'notes'}
              onClick={() => guard(() => setTab('notes'))}
            >
              Notes
            </Button>
          </nav>
          {variant === 'preview' && onOpenRoom && (
            <Button size="sm" onClick={() => onOpenRoom(channelId)}>
              Open room
            </Button>
          )}
        </header>
      )}
      {standbySetup}
      {followControl}
      {(room.streamError || outage) && (
        <p role="status" className="project-room__notice">
          Live updates are interrupted.{' '}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void room.discovery.refetch();
              void room.history.refetch();
            }}
          >
            Refresh conversation
          </Button>
        </p>
      )}
      {notice && (
        <p role="status" className="project-room__notice">
          {notice}
        </p>
      )}
      {tab === 'conversation' ? (
        <>
          {coordinatorPorts && !threadRoot && (
            <RoomCoordinatorBar ports={coordinatorPorts} />
          )}
          {threadRoot && !phone && (
            <div className="project-room__thread-bar">
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Back to #${channelName}`}
                onClick={leaveThread}
              >
                <ArrowLeftGlyph /> #{channelName}
              </Button>
              <h4 className="project-room__thread-title">Thread</h4>
            </div>
          )}
          {threadRoot ? (
            <RoomConversation
              key={`thread:${threadRoot}`}
              label="Thread"
              regionLabel="Messages in this thread"
              className="project-room__conversation"
              rows={threadRows}
              people={people}
              focusId={focusMessage}
              typing={typingLabel}
              trailing={threadAgentRows.length ? threadAgentRows : undefined}
              loading={threadLoading}
              status={
                openThread ? undefined : room.history.isError ? (
                  <ErrorState
                    variant="compact"
                    title="Couldn't load this thread"
                    action={
                      <Button
                        onClick={() =>
                          void (room.history.isFetchNextPageError
                            ? room.history.fetchNextPage()
                            : room.history.refetch())
                        }
                      >
                        Retry
                      </Button>
                    }
                  />
                ) : threadLoading ? (
                  <SkeletonBlock count={2} label="Loading thread" />
                ) : undefined
              }
              empty={
                room.history.isError ? undefined : (
                  <Empty
                    variant="compact"
                    label={
                      threadBeyondWindow
                        ? 'This thread is too far back to open here.'
                        : `This message is not in #${channelName}.`
                    }
                    action={
                      <Button onClick={leaveThread}>
                        Back to #{channelName}
                      </Button>
                    }
                  />
                )
              }
            />
          ) : (
            <RoomConversation
              label="Conversation"
              regionLabel={`Messages in #${channelName}`}
              className="project-room__conversation"
              rows={rows}
              people={people}
              focusId={focusMessage}
              typing={typingLabel}
              trailing={channelAgentRows.length ? channelAgentRows : undefined}
              loading={room.history.isPending}
              status={
                room.history.isError ? (
                  <ErrorState
                    variant="compact"
                    title="Couldn't load history"
                    action={
                      <Button onClick={() => void room.history.refetch()}>
                        Retry
                      </Button>
                    }
                  />
                ) : room.history.isPending && !messages.length ? (
                  <SkeletonBlock count={2} label="Loading chat" />
                ) : undefined
              }
              empty={
                room.history.isError ? undefined : (
                  <Empty
                    variant="compact"
                    label={
                      archived
                        ? 'No messages were posted here.'
                        : 'Start a chat with your project team.'
                    }
                  />
                )
              }
              hasOlder={olderLoadable}
              olderNote={olderNote}
              loadingOlder={room.history.isFetchingNextPage}
              onLoadOlder={() => {
                // The notice stays until earlier messages actually load.
                void room.history.fetchNextPage().then((result) => {
                  if (!result.isError) acknowledgeUnloaded();
                });
              }}
            />
          )}
          {/* The page is covered while Station finds out; this is for after. */}
          {somebodyElse && (
            <LastingState>
              <p className="project-room__notice" role="status">
                Station can’t tell if you’re still the person who opened this
                page, so your drafts and unsent messages are hidden. Reload to
                see them.
              </p>
            </LastingState>
          )}
          {!threadRoot && unsentNotes(unsentElsewhere)}
          {threadRoot && !openThread ? null : view.capabilities.discuss ? (
            <ProjectRoomComposer
              id={`message-${editorId}`}
              view={view}
              slug={slug}
              projectId={projectId}
              requestScope={requestScope}
              channelId={channelId}
              channelName={channelName}
              storageKey={storageKey}
              text={text}
              setText={setText}
              replyTo={replyTarget}
              replyAuthor={replyTarget ? authorOf(replyTarget) : undefined}
              setReplyTo={setReplyTo}
              draft={draft}
              clearDraftIfCurrent={clearDraftIfCurrent}
              recipient={recipient}
              setRecipient={setRecipient}
              participants={participants}
              members={members.data}
              addPerson={(person) =>
                setPeople((current) => [
                  ...(current ?? []).filter((p) => p.id !== person.id),
                  person,
                ])
              }
              onTyping={room.notifyTyping}
              agentControl={agentControl}
              onTracked={setTrackedRequest}
              live={room.live}
              lastSeq={room.lastSeq}
              // Hold sends until a legacy draft's migrated revision has
              // rendered, so an immediate Enter submits the revised draft.
              restored={!unrevised}
              ready={unsent.ready}
              blocked={keeping}
              sending={keeping}
              composer={composer}
              send={() => void send()}
              prepareRecap={() => {
                setText(`Recap Project ${slug} (Project ID: ${projectId}; Room ID: ${view.roomId}).

Summarize this Project, its Tasks, this Room's discussion and shared notes, and related Project sources that current authority and available tools allow you to inspect. Cite evidence IDs and source citations for factual claims; distinguish observed facts from uncertainty.

Report observed freshness and coverage, including timestamps or checkpoints when available, and unavailable, private, or partial sources and gaps. Do not claim access beyond current permissions or infer completion from missing evidence. Do not automatically promote this recap into memory or shared notes.`);
                setNotice(
                  'Recap prompt prepared. Review or edit it, then choose Bring an Agent and Ask in room.',
                );
                composer.current?.focus();
              }}
              refresh={() => {
                void room.discovery.refetch();
                void room.history.refetch();
              }}
              thread={!!openThread}
              files={canAct ? files : undefined}
              editing={canAct ? editing : undefined}
              editPending={room.edit.isPending}
              setEditText={(value) =>
                setEditing((current) =>
                  current ? { ...current, text: value } : current,
                )
              }
              cancelEdit={() => setEditing(undefined)}
              saveEdit={() => void saveEdit()}
              editLast={
                canAct && lastOwnMessage
                  ? () => startEdit(lastOwnMessage)
                  : undefined
              }
            />
          ) : (
            <p className="project-room__notice">
              {archived
                ? 'This channel is read-only.'
                : 'You can read this conversation.'}
            </p>
          )}
        </>
      ) : (
        <div className="project-room__notes">
          <h3>Shared notes</h3>

          <label htmlFor={`note-${editorId}`}>Notes (Markdown)</label>
          <textarea
            id={`note-${editorId}`}
            value={noteText}
            readOnly={!view.capabilities.edit || room.note.isPending}
            onChange={(event) =>
              setNoteDraft((current) => ({
                markdown: event.target.value,
                revision: current?.revision ?? view.note?.revision ?? 0,
                sourceMessageIds:
                  current?.sourceMessageIds ??
                  view.note?.sourceMessageIds ??
                  [],
              }))
            }
          />
          {view.note && (
            <p>
              Updated by {view.note.actor.displayName} ·{' '}
              <time dateTime={view.note.updatedAt}>
                {new Date(view.note.updatedAt).toLocaleString()}
              </time>
            </p>
          )}
          {noteDraft &&
            view.note &&
            noteDraft.revision !== view.note.revision && (
              <div role="alert">
                <p>
                  Shared notes changed while you were editing. Your draft is
                  preserved above.
                </p>
                <details>
                  <summary>Current shared notes</summary>
                  <pre>{view.note.markdown}</pre>
                </details>
                <Button
                  onClick={() =>
                    setNoteDraft((current) =>
                      current
                        ? { ...current, revision: view.note!.revision }
                        : current,
                    )
                  }
                >
                  Use my draft over this version
                </Button>
              </div>
            )}
          <div className="project-room__actions">
            {view.capabilities.edit && (
              <Button
                pending={room.note.isPending}
                disabled={
                  !noteDraft ||
                  new TextEncoder().encode(noteText).length >
                    PROJECT_ROOM_LIMITS.noteBytes ||
                  (!!view.note && noteDraft.revision !== view.note.revision)
                }
                onClick={() => {
                  void saveNote();
                }}
              >
                Save notes
              </Button>
            )}
            {noteDraft && (
              <Button onClick={() => guard(() => setNoteDraft(undefined))}>
                Discard note draft
              </Button>
            )}
          </div>
        </div>
      )}
      {picker && (
        <RoomEmojiPicker
          anchorRef={popoverAnchor}
          onClose={() => setPicker(undefined)}
          onPick={(emoji) => {
            const messageId = picker;
            setPicker(undefined);
            const reacted = messages
              .find((message) => message.messageId === messageId)
              ?.reactions?.find((reaction) => reaction.emoji === emoji)
              ?.actors.some((actor) => actor.id === me.id);
            // Picking an emoji you already used takes it back, as a tap would.
            react(messageId, emoji, !reacted);
          }}
        />
      )}
      {reactionsFor &&
        (() => {
          const message = messages.find(
            (item) => item.messageId === reactionsFor,
          );
          return message?.reactions?.length ? (
            <RoomReactionsSheet
              reactions={reactionViews(message)}
              anchorRef={popoverAnchor}
              onClose={() => setReactionsFor(undefined)}
            />
          ) : null;
        })()}
      <ConfirmModal
        isOpen={!!deleting}
        title="Delete this message?"
        message="Everyone in the channel sees “Message deleted” in its place."
        confirmLabel="Delete"
        variant="danger"
        pending={room.remove.isPending}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(undefined)}
      />
      <DiscardModal />
    </section>
  );
}

/** The Project room's adapter over the shared `RoomComposer` and `@` picker. */
function ProjectRoomComposer({
  id,
  view,
  slug,
  projectId,
  requestScope,
  channelId,
  channelName,
  storageKey,
  text,
  setText,
  replyTo,
  replyAuthor,
  setReplyTo,
  draft,
  clearDraftIfCurrent,
  recipient,
  setRecipient,
  participants,
  restored,
  ready,
  blocked,
  sending,
  composer,
  send,
  prepareRecap,
  refresh,
  thread = false,
  files,
  editing,
  editPending,
  setEditText,
  cancelEdit,
  saveEdit,
  editLast,
  members,
  addPerson,
  onTyping,
  agentControl,
  onTracked,
  live,
  lastSeq,
}: {
  /** The room's newest sequence, live when the stream is. */
  lastSeq: number;
  /** Everyone who may be mentioned, with current names (#4799). */
  members?: readonly ProjectRoomBrowserView['actor'][];
  /** A person picked from the `@` list. */
  addPerson(person: RoomMentionPerson): void;
  /** The reader is (or stopped) typing here (#4798). */
  onTyping(active: boolean): void;
  agentControl: RefObject<ProjectRoomAgentControl | null>;
  onTracked(requestId: string | undefined): void;
  /** The live stream shows Agent requests in the conversation (#4800). */
  live: boolean;
  id: string;
  view: ProjectRoomBrowserView;
  slug: string;
  projectId: string;
  requestScope: ApiRequestScope;
  /** The channel this composer posts and asks in; absent is `#general`. */
  channelId: string | undefined;
  channelName: string;
  storageKey: string;
  text: string;
  setText(value: Update<string>): void;
  replyTo?: string;
  replyAuthor?: string;
  setReplyTo(value: Update<string | undefined>): void;
  draft: ProjectRoomDraft;
  clearDraftIfCurrent(revision: ProjectRoomDraft): void;
  recipient?: { id: string; name: string };
  setRecipient(value: Update<ProjectRoomDraft['recipient']>): void;
  participants: ProjectRoomBrowserView['actor'][];
  restored: boolean;
  /** What waits is known, so a new message can't jump ahead of it. */
  ready: boolean;
  blocked: boolean;
  sending: boolean;
  composer: RefObject<HTMLTextAreaElement | null>;
  send(): void;
  prepareRecap(): void;
  refresh(): void;
  /** Replies go to the open thread (#4795): `replyTo` is its root. */
  thread?: boolean;
  /** The composer's files, when the host stores them (#4812). */
  files?: ReturnType<typeof useRoomAttachments>;
  /** The reader's own message being edited in place of a new one (#4797). */
  editing?: ProjectRoomEdit;
  editPending: boolean;
  setEditText(value: string): void;
  cancelEdit(): void;
  saveEdit(): void;
  /** Up in an empty composer edits the reader's last message. */
  editLast?(): void;
}) {
  const agents = view.capabilities.execute;
  const catalog = useProjectRoomAgent(
    requestScope,
    slug,
    {
      expectedRoomId: view.roomId,
      expectedProjectId: projectId,
      expectedActorId: view.actor.id,
    },
    agents,
    channelId,
  ).catalog;
  const cancelReply = () => setReplyTo(undefined);
  const [recipientNotice, setRecipientNotice] = useState('');
  // A restored (or long-held) recipient must still be an available Agent the
  // reader may ask; otherwise the draft stays as a message.
  useEffect(() => {
    if (!recipient) return;
    if (!agents) {
      setRecipient(undefined);
      setRecipientNotice(
        'The saved Agent is unavailable. Your draft is kept as a message.',
      );
      return;
    }
    if (!catalog.isSuccess || catalog.data?.catalogState === 'reconciling')
      return;
    const current = catalog.data?.agents.find(
      (agent) => agent.slug === recipient.id && agent.available !== false,
    );
    if (!current) {
      setRecipient(undefined);
      setRecipientNotice(
        'The saved Agent is unavailable. Your draft is kept as a message.',
      );
    } else if (current.name !== recipient.name)
      // A renamed Agent keeps its identity; show its current name (#4810 delta 3).
      setRecipient({ id: recipient.id, name: current.name });
  }, [recipient, agents, catalog.isSuccess, catalog.data, setRecipient]);
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);
  const agentPanel = useRef<{
    ask(agentId: string, revision: ProjectRoomDraft): void;
  }>(null);
  // The Agent whose request is not settled yet. While there is one, Ask is
  // disabled rather than refused on press (#4810 round 2).
  const [pendingAgent, setPendingAgent] = useState<string>();
  const pendingName = pendingAgent
    ? (catalog.data?.agents.find((agent) => agent.slug === pendingAgent)
        ?.name ?? pendingAgent)
    : undefined;
  const waiting = !!recipient && !!pendingAgent;
  // People: the room's members (#4799), or, on a host without the
  // directory, whoever is here now. Present people first.
  const here = new Set(participants.map((actor) => actor.id));
  const people = (members ?? participants).filter(
    (actor) => actor.id !== view.actor.id && actor.kind === 'person',
  );
  const candidates: RoomMentionCandidate[] = [
    ...[...people]
      .sort((a, b) => Number(here.has(b.id)) - Number(here.has(a.id)))
      .map((actor) => ({
        id: actor.id,
        name: actor.displayName,
        agent: false,
        ...(here.has(actor.id) ? { description: 'Here now' } : {}),
        ready: true,
      })),
    ...(agents &&
    catalog.isSuccess &&
    catalog.data?.catalogState !== 'reconciling'
      ? (catalog.data?.agents ?? []).map((agent) => ({
          id: agent.slug,
          name: agent.name,
          agent: true,
          handle: agent.slug,
          ready: agent.available !== false,
          unavailableReason: 'Unavailable right now',
        }))
      : []),
  ];
  const mention = useRoomMention({
    candidates,
    enabled: !blocked && !recipient && !editing,
    onPick(candidate, query) {
      if (candidate.agent) {
        setRecipient({ id: candidate.id, name: candidate.name });
        setText(
          (current) => current.slice(0, query.start) + current.slice(query.end),
        );
      } else {
        // A structured mention (#4799): the text reads `@Name`, and the
        // person is remembered by id for the send.
        setText(
          (current) =>
            `${current.slice(0, query.start)}@${candidate.name} ${current.slice(query.end)}`,
        );
        if (members) addPerson({ id: candidate.id, name: candidate.name });
      }
      composer.current?.focus();
    },
  });
  const value = editing ? editing.text : text;
  const tooLong =
    new TextEncoder().encode(value).length > PROJECT_ROOM_LIMITS.textBytes;
  const hasFiles = !!files?.files.length;
  // Saving an edit needs a change; an unchanged text has nothing to save.
  const canSend = editing
    ? !editPending &&
      editing.text !== editing.original &&
      (!!editing.text.trim() || editing.hasFiles) &&
      !tooLong
    : restored &&
      ready &&
      !blocked &&
      (!!text.trim() || (hasFiles && !recipient)) &&
      !files?.busy &&
      !tooLong &&
      !waiting;
  return (
    <>
      {agents && view.capabilities.discuss && (
        <ProjectRoomAgentPanel
          key={`${view.roomId}:${view.actor.id}`}
          requestScope={requestScope}
          slug={slug}
          projectId={projectId}
          channelId={channelId}
          roomId={view.roomId}
          actorId={view.actor.id}
          storageKey={`${storageKey}:agent`}
          prompt={text}
          checkpointSeq={lastSeq}
          replyTo={replyTo}
          blocked={!restored || blocked || !!editing}
          toolsSlot={toolsSlot}
          askRef={agentPanel}
          onPendingChange={setPendingAgent}
          onAsked={clearDraftIfCurrent}
          prepareRecap={prepareRecap}
          refresh={refresh}
          inThread={thread}
          controlRef={agentControl}
          onTracked={onTracked}
          live={live}
        />
      )}
      <RoomComposer
        id={id}
        label={thread ? 'Reply in thread' : 'Message the project'}
        placeholder={thread ? 'Reply in thread' : `Message #${channelName}`}
        value={value}
        onValueChange={(next, caret) => {
          if (editing) {
            setEditText(next);
            return;
          }
          setText(next);
          setRecipientNotice('');
          mention.find(next, caret);
          onTyping(!!next.trim());
        }}
        onSend={() => {
          if (editing) saveEdit();
          else if (recipient) {
            // The revision travels with the accepted request; nothing is
            // recorded for an attempt the panel refuses.
            if (!waiting) agentPanel.current?.ask(recipient.id, draft);
          } else send();
        }}
        canSend={canSend}
        pending={editing ? editPending : sending}
        sendLabel={
          editing
            ? 'Save edit'
            : waiting
              ? `Waiting for ${pendingName}…`
              : recipient
                ? `Ask ${recipient.name}`
                : 'Send message'
        }
        textareaRef={composer}
        sendGlyph={editing ? <CheckGlyph /> : undefined}
        attachments={
          files
            ? {
                port: files,
                // Files go with a new message; an edit changes text only, and
                // an Agent request carries none.
                locked: blocked || !!editing || !!recipient,
                owner: view.roomId,
              }
            : undefined
        }
        inputProps={{
          'aria-controls':
            mention.open && mention.filtered.length
              ? `${id}-mentions`
              : undefined,
          'aria-activedescendant':
            mention.open && mention.filtered.length
              ? `${id}-mentions-option-${mention.selected}`
              : undefined,
          'aria-describedby': `${id}-help`,
          onKeyDown: (event) => {
            mention.onKeyDown(event);
            if (event.defaultPrevented) return;
            const plain =
              !event.shiftKey &&
              !event.altKey &&
              !event.metaKey &&
              !event.ctrlKey;
            if (event.key === 'Escape' && editing) {
              event.preventDefault();
              cancelEdit();
            } else if (
              event.key === 'ArrowUp' &&
              plain &&
              !editing &&
              !text &&
              !hasFiles &&
              editLast
            ) {
              // #4793 deferred this: Up in an empty composer edits your last message.
              event.preventDefault();
              editLast();
            }
          },
          onClick: (event) =>
            mention.find(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
            ),
        }}
        above={
          editing ? (
            <span className="room-composer__chip">
              <EditGlyph /> Editing message
              <Button variant="ghost" size="sm" onClick={cancelEdit}>
                Cancel
              </Button>
            </span>
          ) : (replyTo && !thread) || recipient ? (
            <>
              {replyTo && !thread && (
                <span className="room-composer__chip">
                  Replying to <strong>{replyAuthor}</strong>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={blocked}
                    onClick={cancelReply}
                  >
                    Cancel reply
                  </Button>
                </span>
              )}
              {recipient && (
                <span className="room-composer__chip">
                  Asking <strong>@{recipient.name}</strong>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${recipient.name}`}
                    onClick={() => setRecipient(undefined)}
                  >
                    Remove
                  </Button>
                </span>
              )}
            </>
          ) : undefined
        }
        tools={
          <>
            <IconButton
              aria-label={
                agents ? 'Mention a person or agent' : 'Mention a person'
              }
              title={agents ? 'Mention a person or agent' : 'Mention a person'}
              className="room-composer__tool"
              disabled={blocked || !!recipient || !!editing}
              onClick={() => {
                const field = composer.current;
                const caret = field?.selectionStart ?? text.length;
                const before = text.slice(0, caret);
                const insert = before && !/\s$/.test(before) ? ' @' : '@';
                const next = before + insert + text.slice(caret);
                setText(next);
                mention.openAt(caret + insert.length - 1);
                field?.focus();
              }}
            >
              <span aria-hidden="true">@</span>
            </IconButton>
            <span ref={setToolsSlot} className="room-composer__slot" />
          </>
        }
        below={
          <>
            <RoomMentionPicker
              agents={agents}
              id={`${id}-mentions`}
              state={mention}
              loading={agents && catalog.isPending}
              failed={agents && catalog.isError}
              onClearQuery={() => {
                const query = mention.mention;
                if (!query) return;
                setText(
                  (current) =>
                    `${current.slice(0, query.start)}@${current.slice(query.end)}`,
                );
                mention.openAt(query.start);
                composer.current?.focus();
              }}
            />
            <p className="sr-only" id={`${id}-help`}>
              {editing
                ? 'Enter to save, Escape to cancel the edit.'
                : `Enter to send, Shift+Enter for a new line. Type @ to mention a person${agents ? ' or agent' : ''}.`}
            </p>
            {waiting && (
              <p className="room-composer__status" role="status">
                Waiting for {pendingName}…
              </p>
            )}
            {recipientNotice && (
              <p className="room-composer__status" role="status">
                {recipientNotice}
              </p>
            )}
            {tooLong && (
              <p className="room-composer__status" role="alert">
                This message is too long to send.
              </p>
            )}
          </>
        }
      />
    </>
  );
}

function ProjectRoomAgentPanel({
  requestScope,
  slug,
  projectId,
  channelId,
  roomId,
  actorId,
  storageKey,
  prompt,
  checkpointSeq,
  replyTo,
  inThread = false,
  blocked,
  prepareRecap,
  refresh,
  toolsSlot,
  askRef,
  onAsked,
  onPendingChange,
  controlRef,
  onTracked,
  live,
}: {
  /** Stop and Retry from the conversation's live row (#4800). */
  controlRef: Ref<ProjectRoomAgentControl>;
  /** The request this panel tracks for the reader. */
  onTracked(requestId: string | undefined): void;
  /** The conversation shows the request's state; this panel need not. */
  live: boolean;
  requestScope: ApiRequestScope;
  slug: string;
  projectId: string;
  /** The channel the request lives in; absent is `#general`. */
  channelId: string | undefined;
  roomId: string;
  actorId: string;
  storageKey: string;
  prompt: string;
  checkpointSeq: number;
  replyTo?: string;
  /** A thread's replies have nothing to recap (#4795). */
  inThread?: boolean;
  blocked: boolean;
  prepareRecap(): void;
  refresh(): void;
  /** The composer's tool bar: Recap and Bring an Agent render there. */
  toolsSlot: HTMLElement | null;
  /** Lets an @agent pick in the composer ask through this same request path. */
  askRef: Ref<{ ask(agentId: string, revision: ProjectRoomDraft): void }>;
  /** An @agent request was acknowledged for the draft revision it was asked from. */
  onAsked(revision: ProjectRoomDraft): void;
  /** The Agent whose request is in flight or retained and unsettled. */
  onPendingChange(agentId: string | undefined): void;
}) {
  const guard = {
    expectedRoomId: roomId,
    expectedProjectId: projectId,
    expectedActorId: actorId,
  };
  const [open, setOpen] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [agentId, setAgentId] = useState('');
  const [retained, setRetained] = useState<{
    intent: ProjectRoomAgentIntent;
    requestId?: string;
  }>();
  const [handle, setHandle] = useState<ProjectRoomAgentHandle>();
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [stopped, setStopped] = useState(false);
  const mounted = useRef(true);
  const busy = useRef(false);
  const [settlementVersion, setSettlementVersion] = useState(0);
  const agent = useProjectRoomAgent(
    requestScope,
    slug,
    guard,
    !stopped,
    channelId,
  );
  useEffect(() => {
    mounted.current = true;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw);
        const intent = parseProjectRoomAgentIntent(saved.intent);
        if (
          intent.expectedRoomId === roomId &&
          intent.expectedProjectId === projectId &&
          intent.expectedActorId === actorId
        ) {
          if (
            saved.requestId !== undefined &&
            !isProjectRoomUuid(saved.requestId)
          )
            throw new Error('Invalid request');
          setRetained({
            intent,
            ...(saved.requestId ? { requestId: saved.requestId } : {}),
          });
          setNotice(
            'Previous Agent request retained. Inspect it or retry the exact request.',
          );
        } else sessionStorage.removeItem(storageKey);
      }
      setReady(true);
    } catch {
      setNotice('Agent request storage unavailable.');
    }
    return () => {
      mounted.current = false;
    };
  }, [storageKey, roomId, projectId, actorId]);
  const available =
    agent.catalog.isSuccess &&
    agent.catalog.data?.catalogState !== 'reconciling'
      ? (agent.catalog.data?.agents.filter((a) => a.available !== false) ?? [])
      : [];
  async function act(
    requested: 'request' | 'inspect' | 'reconcile' | 'cancel' | 'retry',
    mentioned?: { agentId: string; revision: ProjectRoomDraft },
  ) {
    if (!ready || stopped || busy.current) return;
    let saved = retained;
    let action: Exclude<typeof requested, 'retry'> =
      requested === 'retry' ? 'request' : requested;
    if (requested === 'retry') {
      // Retry after "Couldn't finish" or "Stopped" is a new request with the
      // same words: the ended one is never replayed (#4800).
      if (!saved?.requestId) return;
      saved = {
        intent: parseProjectRoomAgentIntent({
          ...saved.intent,
          intentId: randomCorrelationId(),
        }),
      };
      action = 'request';
    }
    const chosen = mentioned?.agentId ?? agentId;
    if (mentioned && retained) {
      // A new @agent ask never reuses the retained intent: that is only for
      // an explicit retry (#4810 review 2). One request is tracked at a time.
      const settled =
        handle?.state === 'published' || handle?.state === 'cancelled';
      if (!settled) {
        setNotice(
          'Finish or clear the active Agent request before asking again.',
        );
        return;
      }
      sessionStorage.removeItem(storageKey);
      setRetained(undefined);
      setHandle(undefined);
      saved = undefined;
    }
    if (!saved) {
      if (
        action !== 'request' ||
        blocked ||
        !available.some((a) => a.slug === chosen)
      )
        return;
      saved = {
        intent: parseProjectRoomAgentIntent({
          ...guard,
          intentId: randomCorrelationId(),
          agentId: chosen,
          text: prompt,
          ...(replyTo ? { replyTo } : {}),
        }),
      };
    }
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(saved));
      setRetained(saved);
    } catch {
      setNotice('Enable session storage before requesting an Agent.');
      return;
    }
    busy.current = true;
    setOpen(false);
    try {
      const result = await agent.request.mutateAsync(
        action === 'request'
          ? saved.intent
          : { requestId: saved.requestId!, action },
      );
      if (!mounted.current) return;
      if (
        result.intentId !== saved.intent.intentId ||
        result.agentId !== saved.intent.agentId ||
        result.text !== saved.intent.text ||
        result.replyTo !== saved.intent.replyTo ||
        result.actor.id !== actorId
      )
        throw new ProjectRoomProtocolError('Agent request changed.');
      setHandle(result);
      const next = { intent: saved.intent, requestId: result.requestId };
      setRetained(next);
      sessionStorage.setItem(storageKey, JSON.stringify(next));
      setOpen(false);
      setNotice('');
      // `mentioned` belongs to this accepted call only; a refused call
      // returned above without recording anything.
      if (mentioned) onAsked(mentioned.revision);
      if (result.state === 'published') refresh();
    } catch (error) {
      if (!mounted.current) return;
      if (
        isProjectRoomAccessError(error) ||
        error instanceof ProjectRoomProtocolError
      ) {
        setStopped(true);
        setRetained(undefined);
        setHandle(undefined);
        sessionStorage.removeItem(storageKey);
        setNotice('Agent request access changed. Check Room access.');
      } else
        setNotice(
          'Agent request not confirmed. Retry the same request or inspect its handle.',
        );
    } finally {
      busy.current = false;
      if (mounted.current) setSettlementVersion((version) => version + 1);
    }
  }
  const terminal =
    handle?.state === 'published' || handle?.state === 'cancelled';
  const inspectedCheckpoint = useRef('');
  const requestAction = useRef(act);
  useLayoutEffect(() => {
    requestAction.current = act;
  });
  useImperativeHandle(controlRef, () => ({
    cancel: (requestId: string) => {
      if (retained?.requestId === requestId)
        void requestAction.current('cancel');
    },
    retry: (requestId: string) => {
      if (retained?.requestId === requestId)
        void requestAction.current('retry');
    },
  }));
  const trackedId = retained?.requestId;
  useEffect(() => {
    onTracked(trackedId);
  }, [trackedId, onTracked]);
  useEffect(() => () => onTracked(undefined), [onTracked]);
  useImperativeHandle(askRef, () => ({
    ask: (mentionedAgent: string, revision: ProjectRoomDraft) =>
      void requestAction.current('request', {
        agentId: mentionedAgent,
        revision,
      }),
  }));
  const pendingAgent =
    (retained && !terminal) || agent.request.isPending
      ? retained?.intent.agentId
      : undefined;
  useEffect(() => {
    onPendingChange(pendingAgent);
  }, [pendingAgent, onPendingChange]);
  useEffect(() => () => onPendingChange(undefined), [onPendingChange]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: settlement wakes the latest checkpoint skipped while the request ref was busy.
  useEffect(() => {
    if (!retained?.requestId || stopped || terminal || busy.current) return;
    const key = `${retained.requestId}:${checkpointSeq}`;
    if (inspectedCheckpoint.current === key) return;
    inspectedCheckpoint.current = key;
    void requestAction.current('inspect');
  }, [
    retained?.requestId,
    checkpointSeq,
    stopped,
    terminal,
    settlementVersion,
  ]);

  const tools = retained ? null : (
    <>
      {!inThread && (
        <Button
          size="sm"
          aria-label="Recap Project"
          disabled={blocked || !ready || stopped || !!prompt || !!replyTo}
          title={
            prompt || replyTo
              ? 'Keep or clear your current draft and reply before preparing a recap.'
              : 'Prepare a recap prompt to review before asking an Agent.'
          }
          onClick={() => {
            if (blocked || !ready || stopped || retained || prompt || replyTo)
              return;
            prepareRecap();
          }}
        >
          <span className="room-composer__long">Recap Project</span>
          <span className="room-composer__short" aria-hidden="true">
            Recap
          </span>
        </Button>
      )}
      <Button
        size="sm"
        aria-label="Bring an Agent"
        disabled={
          blocked ||
          !ready ||
          stopped ||
          !prompt.trim() ||
          new TextEncoder().encode(prompt).length >
            PROJECT_ROOM_LIMITS.textBytes
        }
        onClick={() => setOpen(true)}
      >
        <span className="room-composer__long">Bring an Agent</span>
        <span className="room-composer__short" aria-hidden="true">
          Agent
        </span>
      </Button>
    </>
  );
  return (
    <div className="project-room__agent">
      {toolsSlot ? createPortal(tools, toolsSlot) : tools}
      {notice && <p role="status">{notice}</p>}
      {/* With the live stream the conversation's own row shows this. */}
      {handle && !live && (
        <p role="status">
          {handle.failure
            ? `Agent request needs attention: ${handle.failure.replaceAll('_', ' ')}`
            : {
                reserved: 'Agent request accepted.',
                started:
                  'Agent is working. Its answer will appear in the Room.',
                published: 'Agent answer shared in the Room.',
                uncertain:
                  'Agent start could not be confirmed. Check its answer before retrying.',
                cancelled: 'Agent request cancelled.',
              }[handle.state]}
        </p>
      )}
      {retained ? (
        <ActionRow
          overflowLabel="More Agent actions"
          primary={
            terminal ? (
              <Button
                onClick={() => {
                  sessionStorage.removeItem(storageKey);
                  setRetained(undefined);
                  setHandle(undefined);
                  setNotice('');
                }}
              >
                New Agent request
              </Button>
            ) : retained.requestId ? (
              <Button
                pending={agent.request.isPending}
                disabled={stopped}
                onClick={() => void act('reconcile')}
              >
                Check answer
              </Button>
            ) : (
              <Button
                pending={agent.request.isPending}
                disabled={stopped}
                onClick={() => void act('request')}
              >
                Retry same Agent request
              </Button>
            )
          }
          secondary={
            retained.requestId && !terminal ? (
              <Button
                disabled={agent.request.isPending || stopped}
                onClick={() => void act('inspect')}
              >
                Inspect request
              </Button>
            ) : !retained.requestId ? (
              // Without a handle there is nothing to inspect or cancel; the
              // reader can still let it go (#4810 delta 2).
              <Button
                disabled={agent.request.isPending}
                onClick={() => setConfirmAbandon(true)}
              >
                Abandon this request
              </Button>
            ) : undefined
          }
          overflow={
            retained.requestId && !terminal
              ? [
                  {
                    key: 'cancel',
                    label: 'Cancel Agent request',
                    disabled: agent.request.isPending || stopped,
                    onSelect: () => {
                      void act('cancel');
                    },
                  },
                ]
              : []
          }
        />
      ) : null}
      <ConfirmModal
        isOpen={confirmAbandon && !!retained && !retained.requestId}
        title="Stop tracking this request?"
        message="It may still be running, and you won’t be able to retry it from here."
        confirmLabel="Stop tracking"
        variant="warning"
        onCancel={() => setConfirmAbandon(false)}
        onConfirm={() => {
          setConfirmAbandon(false);
          sessionStorage.removeItem(storageKey);
          setRetained(undefined);
          setHandle(undefined);
          setNotice(
            'Request abandoned. It may already have run; check the room before asking again.',
          );
        }}
      />
      {open && (
        <Dialog
          title="Bring an Agent"
          closeLabel="Close Agent selection"
          onClose={() => setOpen(false)}
          footer={
            <Button
              variant="primary"
              pending={agent.request.isPending}
              disabled={
                !available.some((a) => a.slug === agentId) ||
                blocked ||
                stopped ||
                !prompt.trim() ||
                new TextEncoder().encode(prompt).length >
                  PROJECT_ROOM_LIMITS.textBytes
              }
              onClick={() => void act('request')}
            >
              Ask in room
            </Button>
          }
        >
          {agent.catalog.isPending ? (
            <SkeletonBlock label="Loading Agents" />
          ) : agent.catalog.isError ? (
            <p role="alert">
              Agents unavailable.{' '}
              <Button onClick={() => void agent.catalog.refetch()}>
                Retry
              </Button>
            </p>
          ) : agent.catalog.data?.catalogState === 'reconciling' ? (
            <p role="status">
              Agents are updating.{' '}
              <Button onClick={() => void agent.catalog.refetch()}>
                Refresh Agents
              </Button>
            </p>
          ) : !available.length ? (
            <Empty label="Agents unavailable" />
          ) : (
            <label>
              Agent
              <select
                className="project-room__agent-select"
                value={agentId}
                onChange={(event) => setAgentId(event.target.value)}
              >
                <option value="">Choose an Agent</option>
                {available.map((a) => (
                  <option key={a.slug} value={a.slug}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="project-room__text">
            {retained?.intent.text ?? prompt}
          </p>
        </Dialog>
      )}
    </div>
  );
}
