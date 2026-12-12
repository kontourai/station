import {
  type FleetPlacementRequest,
  isFleetPlacementResult,
  isRunnerCapacitySnapshot,
  type RunnerCapacityPolicy,
} from '@kontourai/station-contracts/contribution';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ApiRequestScope,
  authenticatedFetch,
  readEnvelopeOrThrow,
} from '../client/http';

async function request(
  scope: ApiRequestScope,
  path: 'placement' | 'capacity',
  method: 'GET' | 'POST' | 'PUT',
  body?: object,
  signal?: AbortSignal,
) {
  const response = await authenticatedFetch(
    `${scope.apiBase}/api/project-contributions/${path}`,
    {
      requestScope: scope,
      signal,
      method,
      timeoutMs: 15_000,
      ...(body
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    },
  );
  return readEnvelopeOrThrow<unknown>(response);
}

export async function checkFleetPlacement(
  scope: ApiRequestScope,
  input: FleetPlacementRequest,
  signal?: AbortSignal,
) {
  const result = await request(scope, 'placement', 'POST', input, signal);
  if (!isFleetPlacementResult(result, input))
    throw new Error('Invalid Station comparison.');
  return result;
}

type CapacityChange = RunnerCapacityPolicy & { expectedRevision: number };
async function capacity(
  scope: ApiRequestScope,
  change?: CapacityChange,
  signal?: AbortSignal,
) {
  const data = await request(
    scope,
    'capacity',
    change ? 'PUT' : 'GET',
    change,
    signal,
  );
  if (!isRunnerCapacitySnapshot(data))
    throw new Error('Invalid task capacity.');
  return data;
}

export function useRunnerCapacity(scope: ApiRequestScope) {
  const client = useQueryClient();
  const queryKey = [
    'runner-capacity',
    scope.apiBase,
    scope.authorityKey,
  ] as const;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => capacity(scope, undefined, signal),
    refetchInterval: (query) =>
      [403, 404].includes(
        (query.state.error as { status?: number } | null)?.status ?? 0,
      )
        ? false
        : 15_000,
    retry: false,
    gcTime: 0,
  });
  const update = useMutation({
    mutationFn: (change: CapacityChange) => capacity(scope, change),
    retry: false,
    onSettled: () => client.invalidateQueries({ queryKey, exact: true }),
  });
  return { query, update };
}
