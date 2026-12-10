import type { ProjectRoomChannel } from '@kontourai/station-contracts/project-room';
import {
  isReadMarkerUnavailable,
  type ReadMarkerState,
  type ReadMarkerSummary,
  type ReadMarkerTarget,
  readMarkerTargetKey,
} from '@kontourai/station-contracts/read-markers';

export interface ConversationUnread {
  unread: boolean;
  /** Records after the marker; capped by the server at 99. */
  count?: number;
  /** An unread message names the reader (#4799). */
  mentioned?: boolean;
}

export interface ChannelEntry {
  kind: 'channel';
  key: string;
  channel: ProjectRoomChannel;
  unread: ConversationUnread | undefined;
  /** An Agent request in this channel is reserved or started (#4800). */
  working: boolean;
}

export function channelTarget(
  projectSlug: string,
  channel: Pick<ProjectRoomChannel, 'channelId'>,
): ReadMarkerTarget {
  return { kind: 'project-room', projectSlug, roomId: channel.channelId };
}

/** Listed channels: the server's order (default first, then by name), live only. */
export function listedChannels(
  channels: readonly ProjectRoomChannel[] | undefined,
): ProjectRoomChannel[] {
  return (channels ?? []).filter((channel) => !channel.archivedAt);
}

/** The Tasks most recently updated first, bounded for one summary request. */
export function readStates(
  summary: ReadMarkerSummary | undefined,
): Map<string, ReadMarkerState | 'unavailable'> {
  const states = new Map<string, ReadMarkerState | 'unavailable'>();
  for (const item of summary?.items ?? [])
    states.set(
      readMarkerTargetKey(item.target),
      isReadMarkerUnavailable(item) ? 'unavailable' : item,
    );
  return states;
}

function unreadOf(
  state: ReadMarkerState | 'unavailable' | undefined,
): ConversationUnread | undefined {
  if (!state || state === 'unavailable') return undefined;
  return {
    unread: state.unread,
    ...(state.unreadCount !== undefined ? { count: state.unreadCount } : {}),
    ...(state.mentioned ? { mentioned: true } : {}),
  };
}

export function channelEntries(
  projectSlug: string,
  channels: readonly ProjectRoomChannel[],
  states: Map<string, ReadMarkerState | 'unavailable'>,
  workingChannels: ReadonlySet<string> = new Set(),
): ChannelEntry[] {
  return channels.map((channel) => {
    const key = readMarkerTargetKey(channelTarget(projectSlug, channel));
    return {
      kind: 'channel',
      key,
      channel,
      unread: unreadOf(states.get(key)),
      working: workingChannels.has(channel.channelId),
    };
  });
}
