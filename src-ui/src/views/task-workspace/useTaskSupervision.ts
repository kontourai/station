import type {
  ProjectSupervisionIntent,
  ProjectSupervisionView,
  TaskAwayPlan,
} from '@kontourai/station-contracts/project-supervision';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  hashKey,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

export type AwayAction =
  | { action: 'start-away'; revision: string; hours: number; maxWakes: number }
  | { action: 'stop-away' };

export function supervisionKey(
  authority: ApiRequestScope | undefined,
  projectId: string,
  taskId: string,
  taskCreatedAt: string,
) {
  return [
    'project-supervision',
    authority?.apiBase,
    authority?.authorityKey,
    projectId,
    taskId,
    taskCreatedAt,
  ];
}

// Details follows the panel's result without owning a second query observer.
export function useHasTaskHandoff(
  authority: ApiRequestScope | undefined,
  projectId: string,
  taskId: string,
  taskCreatedAt: string,
) {
  const flags = useSurfaceVisibilityFlags();
  const cache = useQueryClient().getQueryCache();
  const hash = hashKey(
    supervisionKey(authority, projectId, taskId, taskCreatedAt),
  );
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe(({ query }) => {
        if (query.queryHash === hash) notify();
      }),
    [cache, hash],
  );
  const read = () => {
    const state = cache.get<ProjectSupervisionView>(hash)?.state;
    return (
      state?.status === 'success' &&
      !!state.data?.intent?.away &&
      !!state.data.away
    );
  };
  const saved = useSyncExternalStore(subscribe, read, read);
  return (
    !!authority &&
    flags.has('project-supervision') &&
    flags.has('coordinator-session') &&
    saved
  );
}

const textList = (items: string[]) =>
  Array.isArray(items) && items.every((item) => typeof item === 'string');

function readablePlan(plan: TaskAwayPlan) {
  return (
    !!plan &&
    typeof plan.revision === 'string' &&
    typeof plan.goal === 'string' &&
    typeof plan.lead === 'string' &&
    typeof plan.coordinator === 'string' &&
    textList(plan.requirements)
  );
}

// Reject incomplete reports before either the polling timer or the panel
// consumes them. An unreadable handoff must never look like a fresh setup.
function readableReport({
  intent,
  away,
  wakes,
  serverNow,
}: ProjectSupervisionView) {
  return (
    Number.isFinite(serverNow) &&
    Array.isArray(wakes) &&
    wakes.every(
      (wake) =>
        wake &&
        typeof wake.id === 'string' &&
        Number.isInteger(wake.generation) &&
        ['pending', 'queued', 'attention'].includes(wake.state),
    ) &&
    (away === undefined ||
      (!!away &&
        textList(away.questions) &&
        textList(away.decisions) &&
        (away.plan === undefined || readablePlan(away.plan)))) &&
    (intent === null ||
      (!!intent &&
        Number.isInteger(intent.generation) &&
        ['active', 'paused', 'cancelled'].includes(intent.state) &&
        Number.isFinite(intent.policy?.stopAt) &&
        Number.isInteger(intent.policy?.maxWakes) &&
        (intent.away === undefined ||
          (!!away &&
            readablePlan(intent.away) &&
            Number.isFinite(intent.away.startedAt) &&
            Number.isInteger(intent.away.generation)))))
  );
}

// Only the active Task's supervision policy and wakes refresh here.
export function useTaskSupervision(
  authority: ApiRequestScope,
  projectId: string,
  taskId: string,
  taskCreatedAt: string,
  maxWakes: number,
) {
  const client = useQueryClient();
  const key = supervisionKey(authority, projectId, taskId, taskCreatedAt);
  const path = `${authority.apiBase}/api/tasks/${encodeURIComponent(taskId)}/supervision?taskCreatedAt=${encodeURIComponent(taskCreatedAt)}`;
  const query = useQuery<ProjectSupervisionView>({
    queryKey: key,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: ({ state }) => {
      const view = state.data;
      return state.status === 'success' &&
        view?.intent?.state === 'active' &&
        view.serverNow < view.intent.policy.stopAt
        ? 30_000
        : false;
    },
    queryFn: async ({ signal }) => {
      const response = await getJson(`${path}&away=1`, {
        requestScope: authority,
        signal,
      });
      if (response.status === 404 || response.status === 501)
        throw new Error(
          'Turn on the project supervision preview or update this Station.',
        );
      const view = await readEnvelopeOrThrow<ProjectSupervisionView>(response);
      if (!view || !readableReport(view))
        throw new Error('Could not read Task supervision.');
      return view;
    },
  });
  const mutate = useMutation({
    retry: false,
    mutationFn: async (
      state: ProjectSupervisionIntent['state'] | AwayAction,
    ) => {
      const view = query.data;
      if (typeof state === 'object')
        return readEnvelopeOrThrow(
          await mutateJson(
            path,
            'PUT',
            { requestScope: authority },
            {
              ...state,
              expectedGeneration: view?.intent?.generation ?? 0,
            },
          ),
        );
      if (
        !view?.coordinatorConversationId &&
        !view?.intent?.coordinatorConversationId
      )
        throw new Error(
          'Designate your coordinator before enabling supervision.',
        );
      return readEnvelopeOrThrow(
        await mutateJson(
          path,
          'PUT',
          { requestScope: authority },
          {
            projectId,
            taskCreatedAt,
            expectedGeneration: view?.intent?.generation ?? 0,
            state,
            coordinatorConversationId:
              view?.intent?.coordinatorConversationId ??
              view?.coordinatorConversationId,
            policy: view?.intent?.policy ?? {
              maxWakes,
              maxNoProgressWakes: 2,
              minIntervalMs: 60_000,
              stopAt: (view?.serverNow ?? 0) + 24 * 60 * 60_000,
            },
          },
        ),
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  return { query, mutate };
}
