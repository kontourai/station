import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { readCheckpointTurnDiff } from '@kontourai/station-sdk/client/checkpoint-restore';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import { CheckpointRestoreButton } from './CheckpointRestoreButton';

const loadTurnDiff = () =>
  import('../coding-layout/DiffPanel').then(({ ObservedDiffPanel }) => ({
    default: ObservedDiffPanel,
  }));

export function TurnChanges({
  sessionId,
  turnId,
  hasChanges,
}: {
  sessionId: string;
  turnId: string;
  hasChanges: boolean;
}) {
  const host = useApiBase();
  const hostScope = useHostRequestAuthorityScope();
  const target = useOptionalConversationConnection();
  const apiBase = target?.apiBase ?? host.apiBase;
  const scope = target ? target.requestScope : hostScope;
  const allowed =
    !!scope?.isCurrent() &&
    hasChanges &&
    target?.record?.readOnly !== true &&
    (!target?.station ||
      target.station.capabilities.checkpointRestore.state === 'allowed');
  const previews = useFeaturePreviewsQuery(
    apiBase,
    { enabled: allowed },
    scope,
  );
  const enabled =
    allowed &&
    previews.data?.some(
      (preview) => preview.id === 'parallel-worktree' && preview.enabled,
    ) === true;
  const [expanded, setExpanded] = useState(false);
  const queryKey = [
    'turn-checkpoint-diff',
    apiBase,
    scope?.authorityKey,
    sessionId,
    turnId,
  ];
  const query = useQuery({
    queryKey,
    enabled: enabled && expanded,
    queryFn: ({ signal }) =>
      readCheckpointTurnDiff(apiBase, sessionId, turnId, scope!, signal),
  });
  return (
    <>
      {enabled && (
        <>
          <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
            <summary>Diff</summary>
            {expanded && (
              <div className="message__turn-diff">
                <LazyBoundary
                  load={loadTurnDiff}
                  pending={<SkeletonBlock />}
                  componentProps={{
                    diff: query.data ?? '',
                    loading: query.isPending,
                    error: query.isError ? 'Turn diff is unavailable.' : null,
                    observationKey: JSON.stringify(queryKey),
                    onRetry: () => void query.refetch(),
                  }}
                />
              </div>
            )}
          </details>
          <CheckpointRestoreButton
            sessionId={sessionId}
            turnId={turnId}
            undoTurn
          />
        </>
      )}
      <CheckpointRestoreButton sessionId={sessionId} turnId={turnId} />
    </>
  );
}
