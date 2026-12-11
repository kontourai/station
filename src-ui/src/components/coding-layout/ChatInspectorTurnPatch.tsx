import { readCheckpointTurnDiff } from '@kontourai/station-sdk/client/checkpoint-restore';
import { useQuery } from '@tanstack/react-query';
import type { ChatTurnPatchTarget } from '../chat/ChatTurnPatchContext';
import { ObservedDiffPanel } from './DiffPanel';

export function ChatInspectorTurnPatch({
  target,
}: {
  target: ChatTurnPatchTarget;
}) {
  const { apiBase, scope, sessionId, turnId } = target;
  const queryKey = [
    'turn-checkpoint-diff',
    apiBase,
    scope.authorityKey,
    sessionId,
    turnId,
  ];
  const query = useQuery({
    queryKey,
    enabled: scope.isCurrent(),
    queryFn: ({ signal }) =>
      readCheckpointTurnDiff(apiBase, sessionId, turnId, scope, signal),
  });
  return (
    <ObservedDiffPanel
      diff={scope.isCurrent() ? (query.data ?? '') : ''}
      loading={scope.isCurrent() && query.isPending}
      error={
        query.isError || !scope.isCurrent()
          ? 'Turn patch is unavailable.'
          : null
      }
      onRetry={scope.isCurrent() ? () => void query.refetch() : undefined}
      observationKey={JSON.stringify(queryKey)}
    />
  );
}
