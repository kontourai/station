import {
  fetchReadMarkerSummary,
  readMarkerQueries,
  useReadMarkerSummaryQuery,
} from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  useProjectRoomChannels,
  useProjectRoomLiveIndex,
  workingProjectRoomAgents,
} from '@kontourai/station-sdk/project-rooms';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { isUnfinishedProject } from '../../lib/unfinished-project';
import {
  type ChannelEntry,
  channelEntries,
  channelTarget,
  listedChannels,
  readStates,
} from './projectConversationIndex';

/**
 * Unread state is re-read on this interval while a list is on screen: a
 * second device's read, or a message in a channel nobody here has open,
 * reaches this list within one interval. Opening a room here invalidates it
 * at once (`useMarkReadMutation`).
 */
export const CONVERSATION_SUMMARY_REFRESH_MS = 30_000;
/** A burst of live activity re-reads the summary once, this long after it. */
const LIVE_SUMMARY_SETTLE_MS = 750;

export interface ProjectConversationIndex {
  channels: {
    entries: ChannelEntry[];
    isPending: boolean;
    isError: boolean;
    /** The host predates channels: only its default room exists. */
    unsupported: boolean;
    /** The Project is not on this Station: nothing to list or retry. */
    projectMissing: boolean;
    /** Its setup was cut off: its room says so and can finish it. */
    setupUnfinished: boolean;
    retry(): void;
    /**
     * Channels are listed but their unread state could not be read: the rows
     * stay, at normal weight, beside a retry.
     */
    unreadError: boolean;
    retryUnread(): void;
  };
}

export interface MemberConversationIndexSource {
  isCurrent(): boolean;
}

/** The unread state and live work in a Project's channels. */
export function useProjectConversationIndex(
  project: { slug: string; id: string },
  requestScope: ApiRequestScope | undefined,
  enabled: boolean,
  member?: MemberConversationIndexSource,
): ProjectConversationIndex {
  const memberOnly = member !== undefined;
  const active = enabled && !!requestScope && (member?.isCurrent() ?? true);
  const channels = useProjectRoomChannels(
    requestScope ?? { apiBase: '', authorityKey: '' },
    project.slug,
    project.id,
    active,
  );
  const listed = useMemo(
    () =>
      listedChannels(
        memberOnly && (!active || channels.list.isError)
          ? undefined
          : channels.list.data,
      ),
    [active, channels.list.data, channels.list.isError, memberOnly],
  );
  const targets = useMemo(
    () => listed.map((channel) => channelTarget(project.slug, channel)),
    [listed, project.slug],
  );
  const settled = !channels.list.isPending || channels.unsupported;
  const operatorSummary = useReadMarkerSummaryQuery(targets, {
    enabled: !member && active && settled,
    refetchInterval: active ? CONVERSATION_SUMMARY_REFRESH_MS : false,
  });
  const summaryOptions = readMarkerQueries.summary(targets);
  const memberSummary = useQuery({
    queryKey: [
      ...summaryOptions.queryKey,
      requestScope?.apiBase,
      requestScope?.authorityKey,
    ],
    queryFn: async ({ signal }) => {
      if (!member?.isCurrent() || !requestScope)
        throw new Error('The Station connection changed.');
      const result = await fetchReadMarkerSummary(
        requestScope.apiBase,
        targets,
        {
          requestScope,
          signal,
        },
      );
      if (!member.isCurrent())
        throw new Error('The Station connection changed.');
      return result;
    },
    enabled: !!member && active && settled && targets.length > 0,
    staleTime: summaryOptions.staleTime,
    refetchInterval: active ? CONVERSATION_SUMMARY_REFRESH_MS : false,
    retry: false,
  });
  const summary = member ? memberSummary : operatorSummary;
  const summaryData =
    member && (!active || summary.isError) ? undefined : summary.data;
  const states = useMemo(() => readStates(summaryData), [summaryData]);
  // One live connection for every listed channel (#4798): a new message or
  // change re-reads the summary (unread, mentions) soon after, coalesced.
  const refetchSummary = summary.refetch;
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onActivity = useCallback(() => {
    if (pending.current) return;
    pending.current = setTimeout(() => {
      pending.current = undefined;
      void refetchSummary();
    }, LIVE_SUMMARY_SETTLE_MS);
  }, [refetchSummary]);
  useEffect(() => () => clearTimeout(pending.current), []);
  const channelIds = useMemo(
    () => listed.map((channel) => channel.channelId),
    [listed],
  );
  const live = useProjectRoomLiveIndex(
    requestScope ?? { apiBase: '', authorityKey: '' },
    project.slug,
    channelIds,
    active,
    onActivity,
  );
  const workingChannels = useMemo(
    () =>
      new Set(
        [...live]
          .filter(([, room]) => workingProjectRoomAgents(room.agents).length)
          .map(([id]) => id),
      ),
    [live],
  );
  return {
    channels: {
      entries: channelEntries(project.slug, listed, states, workingChannels),
      isPending: channels.list.isPending && !channels.unsupported,
      isError:
        channels.list.isError &&
        !channels.unsupported &&
        !channels.projectMissing,
      unsupported: channels.unsupported,
      projectMissing: channels.projectMissing,
      setupUnfinished: isUnfinishedProject(channels.list.error),
      retry: () => void channels.list.refetch(),
      unreadError: listed.length > 0 && summary.isError,
      retryUnread: () => void summary.refetch(),
    },
  };
}
