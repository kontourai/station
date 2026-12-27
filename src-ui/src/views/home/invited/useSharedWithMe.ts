import {
  READ_MARKER_SUMMARY_MAX_TARGETS,
  readMarkerTargetKey,
} from '@kontourai/station-contracts/read-markers';
import {
  fetchReadMarkerSummary,
  readMarkerQueries,
  StationHttpError,
} from '@kontourai/station-sdk';
import {
  listProjectRoomChannels,
  projectRoomChannelsKey,
} from '@kontourai/station-sdk/project-rooms';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  channelTarget,
  listedChannels,
  readStates,
} from '../../../components/project-conversations/projectConversationIndex';
import type { SharedProject } from '../../../components/shared-with-you/SharedProjects';
import { useHostRequestAuthorityScope } from '../../../contexts/ApiBaseContext';
import { useScopedProjectsQuery } from '../../../contexts/ProjectsContext';
import { memberProjectSharedTasksOptions } from '../../project-page/useMemberProjectSharedWork';
import { firstSharedTasks, newIn } from './shared-tasks';

const LOOK_AGAIN_MS = 30_000;
/** How long the rows wait for their Tasks, so none comes in above another. */
const TASKS_WAIT_MS = 2_500;

const refused = (error: unknown) =>
  error instanceof StationHttpError && [401, 403, 404].includes(error.status);

/**
 * What is shared with the person who is looking, by the few reads Station
 * answers them: their Projects and, for the first `limit`, the channels, the
 * shared Tasks and what is unread. The other Projects are read when shown.
 */
export function useSharedWithMe(limit: number) {
  const scope = useHostRequestAuthorityScope();
  const list = useScopedProjectsQuery({
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    // The page says that what is shared appears by itself.
    refetchInterval: LOOK_AGAIN_MS,
  });
  const projects = Array.isArray(list.data) ? list.data : undefined;
  const asked = (projects ?? []).slice(0, limit);
  const current = Boolean(scope?.isCurrent());
  const channels = useQueries({
    queries: asked.map(({ id, slug }) => ({
      queryKey: [
        ...projectRoomChannelsKey(
          scope ?? { apiBase: '', authorityKey: '' },
          id,
        ),
        slug,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        if (!scope) throw new Error('Access to this Station is unavailable.');
        return listProjectRoomChannels(scope, slug, signal);
      },
      enabled: current,
      retry: false,
      staleTime: 0,
      refetchOnWindowFocus: true,
    })),
  });
  const tasks = useQueries({
    queries: asked.map((project) =>
      memberProjectSharedTasksOptions(project, scope),
    ),
  });
  const rooms = asked.flatMap(({ slug }, index) =>
    listedChannels(channels[index]?.data).map((channel) => ({
      slug,
      name: channel.name,
      target: channelTarget(slug, channel),
    })),
  );
  // One question for all Projects; Station refuses a longer one.
  const targets = rooms
    .slice(0, READ_MARKER_SUMMARY_MAX_TARGETS)
    .map(({ target }) => target);
  const summary = useQuery({
    queryKey: [
      ...readMarkerQueries.summary(targets).queryKey,
      scope?.apiBase,
      scope?.authorityKey,
    ],
    queryFn: ({ signal }) => {
      if (!scope) throw new Error('Access to this Station is unavailable.');
      return fetchReadMarkerSummary(scope.apiBase, targets, {
        requestScope: scope,
        signal,
      });
    },
    enabled:
      current &&
      targets.length > 0 &&
      channels.every(({ isPending }) => !isPending),
    retry: false,
    refetchInterval: LOOK_AGAIN_MS,
  });
  const states = readStates(summary.data);

  // A Project that is no longer shared leaves; the list is read again.
  const gone = asked
    .filter(
      (_, index) =>
        refused(channels[index]?.error) || refused(tasks[index]?.error),
    )
    .map(({ id }) => id);
  const goneKey = gone.join();
  const { refetch } = list;
  useEffect(() => {
    if (goneKey) void refetch();
  }, [goneKey, refetch]);

  const answered = tasks.every(({ isPending }) => !isPending);
  const [waited, setWaited] = useState(false);
  const known = projects !== undefined;
  useEffect(() => {
    if (!known) return;
    const timer = setTimeout(() => setWaited(true), TASKS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [known]);
  const ready = known && (answered || waited);
  // Tasks that came after the rows could be read are only counted, in a line
  // that has its place; they stand under their Project at the next look.
  const [late, setLate] = useState<readonly string[]>();
  if (ready && !late)
    setLate(
      asked.filter((_, index) => tasks[index]?.isPending).map(({ id }) => id),
    );

  const shared = asked
    .filter(({ id }) => !gone.includes(id))
    .map((project): SharedProject => {
      const read = tasks[asked.indexOf(project)]?.data ?? [];
      const { shown, all } = firstSharedTasks(read);
      const isLate = late?.includes(project.id);
      const news = newIn(
        rooms
          .filter(({ slug, target }) => {
            const state = states.get(readMarkerTargetKey(target));
            return (
              slug === project.slug &&
              state !== undefined &&
              state !== 'unavailable' &&
              state.unread
            );
          })
          .map(({ name }) => name),
      );
      const counted =
        isLate && read.length > 0
          ? `${read.length} shared ${read.length === 1 ? 'Task' : 'Tasks'}`
          : undefined;
      return {
        id: project.id,
        slug: project.slug,
        name: project.name,
        icon: project.icon,
        detail: [news, counted].filter(Boolean).join(' · ') || undefined,
        isNew: news !== undefined,
        ...(isLate ? {} : { tasks: shown, allTasks: all }),
      };
    });
  return {
    ready,
    shared,
    /** Projects beyond the ones that were asked about. */
    more: Math.max(0, (projects?.length ?? 0) - asked.length),
    total: projects?.length ?? 0,
    /** The name of a Project of this list; two can have a channel alike. */
    nameOf: (slug: unknown) =>
      projects?.find((project) => project.slug === slug)?.name,
    failed: list.isError && !known,
    retry: () => void refetch(),
  };
}
