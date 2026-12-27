import type {
  WorkEdit,
  WorkSnapshot,
} from '@kontourai/station-contracts/work-follow-up';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

type Delta = WorkSnapshot & { revision: string; keys?: string[] };
function useSource() {
  const scope = useHostRequestAuthorityScope();
  const enabled = useSurfaceVisibilityFlags().has('work-follow-up');
  return {
    scope,
    enabled: enabled && !!scope?.isCurrent(),
    url: `${scope?.apiBase}/api/pull-request-feedback/work-map`,
    key: ['work-map', scope?.apiBase, scope?.authorityKey],
  };
}
export function useWorkMap() {
  const { scope, enabled, url, key } = useSource();
  const client = useQueryClient();
  return useQuery({
    queryKey: key,
    enabled,
    retry: false,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    staleTime: 15_000,
    gcTime: 0,
    queryFn: async ({ signal }): Promise<Delta> => {
      if (!scope?.isCurrent()) throw Error('Station changed.');
      const old = client.getQueryData<Delta>(key);
      const data = await readEnvelopeOrThrow<Delta>(
        await getJson(
          url + (old ? `?since=${encodeURIComponent(old.revision)}` : ''),
          { requestScope: scope, signal },
        ),
      );
      if (!scope.isCurrent()) throw Error('Station changed.');
      if (!data) throw Error('Follow-ups were unavailable.');
      if (!data.keys) return data;
      const rows = new Map(old?.items.map((i) => [i.key, i]));
      for (const item of data.items) rows.set(item.key, item);
      return {
        ...data,
        items: data.keys.map((k) => {
          const row = rows.get(k);
          if (!row) throw Error('Follow-ups changed. Refresh the page.');
          return row;
        }),
      };
    },
  });
}
export function useSaveWork() {
  const { scope, enabled, key, url } = useSource();
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async (edit: WorkEdit) => {
      if (!enabled || !scope?.isCurrent()) throw Error('Station changed.');
      await readEnvelopeOrThrow(
        await mutateJson(url, 'POST', { requestScope: scope }, edit),
      );
      if (!scope.isCurrent()) throw Error('Station changed.');
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
}
