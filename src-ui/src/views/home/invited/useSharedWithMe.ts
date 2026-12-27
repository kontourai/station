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
import { rowsShown } from '../home-card-sizes';
import {
  firstSharedTasks,
  newIn,
  type StandingTasks,
  standNow,
  tasksInPlace,
} from './shared-tasks';
import { useLookAgain } from './useLookAgain';

/** How long the rows wait for their Tasks, so none comes in above another. */
const TASKS_WAIT_MS = 2_500;

/** Not a sign-in that ran out: that says nothing about what is shared. */
const refused = (error: unknown) =>
  error instanceof StationHttpError && [403, 404].includes(error.status);

interface Stands {
  /** The look it belongs to. */
  since: number;
  /** The Projects in their order. */
  order: readonly string[];
  /** Absent for a Project whose Tasks had not answered. */
  tasks: ReadonlyMap<string, StandingTasks>;
}

/**
 * What is shared with the person who is looking, by the few reads Station
 * answers them: their Projects and, for the first `limit`, the channels, the
 * shared Tasks and what is unread. The other Projects are read when shown.
 * All of it, and what `also` asks for, is read again in one rhythm.
 */
export function useSharedWithMe(limit: number, also: () => void) {
  const scope = useHostRequestAuthorityScope();
  const list = useScopedProjectsQuery({
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
  const projects = Array.isArray(list.data) ? list.data : undefined;
  const asked = (projects ?? []).slice(
    0,
    rowsShown(projects?.length ?? 0, limit),
  );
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
      // Kept for ten minutes otherwise, on coming back to Home.
      refetchOnMount: 'always' as const,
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
  });
  // The page says that what is shared appears by itself.
  const { since, lookNow } = useLookAgain(() => {
    if (!scope?.isCurrent()) return;
    // A read that has not answered yet is not sent a second time.
    for (const read of [list, ...channels, ...tasks])
      void read.refetch({ cancelRefetch: false });
    if (targets.length > 0) void summary.refetch({ cancelRefetch: false });
    also();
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
    if (goneKey) void refetch({ cancelRefetch: false });
  }, [goneKey, refetch]);

  const known = projects !== undefined;
  const answered = tasks.every(
    ({ dataUpdatedAt, errorUpdatedAt }) =>
      Math.max(dataUpdatedAt, errorUpdatedAt) >= since,
  );
  const [waited, setWaited] = useState<number>();
  useEffect(() => {
    if (!known) return;
    const timer = setTimeout(() => setWaited(since), TASKS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [known, since]);
  // Nothing comes in above what can be read. From here to the next look a row
  // keeps its place; what is new is counted, in a line that has its own.
  const [kept, setKept] = useState<Stands>();
  if (known && (answered || waited === since) && kept?.since !== since)
    setKept({
      since,
      order: asked.map(({ id }) => id),
      tasks: new Map(
        asked.flatMap(({ id }, index) => {
          const read = tasks[index]?.data;
          return read ? [[id, standNow(read)] as const] : [];
        }),
      ),
    });
  const ready = known && kept !== undefined;
  const stands = kept?.since === since ? kept : undefined;
  const placeOf = (id: string) => {
    const place = stands?.order.indexOf(id) ?? -1;
    return place < 0 ? Number.POSITIVE_INFINITY : place;
  };

  const shared = asked
    .filter(({ id }) => !gone.includes(id))
    .map((project): SharedProject => {
      const read = tasks[asked.indexOf(project)]?.data ?? [];
      const standing = stands?.tasks.get(project.id);
      const isLate = stands !== undefined && standing === undefined;
      const { shown, all, added } = standing
        ? tasksInPlace(read, standing)
        : { ...firstSharedTasks(read), added: 0 };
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
          : added > 0
            ? `${added} new ${added === 1 ? 'Task' : 'Tasks'}`
            : undefined;
      return {
        id: project.id,
        slug: project.slug,
        name: project.name,
        icon: project.icon,
        detail: [news, counted].filter(Boolean).join(' · ') || undefined,
        isNew: news !== undefined || added > 0,
        ...(isLate ? {} : { tasks: shown, allTasks: all }),
      };
    })
    .sort((a, b) => {
      const [first, second] = [placeOf(a.id), placeOf(b.id)];
      return first === second ? 0 : first - second;
    });
  return {
    /** The sign-in ran out: Station put away what it had read for them. */
    locked: scope === undefined,
    ready,
    /** This look, once its rows have their places. */
    stands: stands?.since,
    lookNow,
    shared,
    /** Projects beyond the ones that were asked about. */
    more: Math.max(0, (projects?.length ?? 0) - asked.length),
    total: (projects?.length ?? 0) - gone.length,
    /** The name of a Project of this list; two can have a channel alike. */
    nameOf: (slug: unknown) =>
      projects?.find((project) => project.slug === slug)?.name,
    failed: list.isError && !known,
    retry: () => void refetch({ cancelRefetch: false }),
  };
}
