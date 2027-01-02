import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { useContext, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import { ChatTurnPatchContext } from './ChatTurnPatchContext';
import { CheckpointRestoreButton } from './CheckpointRestoreButton';

const loadTurnDiff = () =>
  import('../coding-layout/ChatInspectorTurnPatch').then(
    ({ ChatInspectorTurnPatch }) => ({ default: ChatInspectorTurnPatch }),
  );

export function TurnChanges({
  sessionId,
  turnId,
  hasChanges,
  canMutate = true,
  redesigned = false,
}: {
  sessionId: string;
  turnId: string;
  hasChanges: boolean;
  canMutate?: boolean;
  redesigned?: boolean;
}) {
  const host = useApiBase();
  const hostScope = useHostRequestAuthorityScope();
  const target = useOptionalConversationConnection();
  const openPatch = useContext(ChatTurnPatchContext);
  const apiBase = target?.apiBase ?? host.apiBase;
  const scope = target ? target.requestScope : hostScope;
  const allowed =
    canMutate &&
    !!scope?.isCurrent() &&
    hasChanges &&
    target?.record?.readOnly !== true &&
    (!target?.station ||
      (target.station.isCurrent() &&
        target.station.capabilities.checkpointRestore.state === 'allowed'));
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
  const patch =
    enabled && scope
      ? {
          apiBase,
          scope,
          sessionId,
          turnId,
          station: target?.station,
          host:
            apiBase === host.apiBase &&
            hostScope?.isCurrent() === true &&
            scope.authorityKey === hostScope.authorityKey,
        }
      : null;
  return (
    <>
      {patch && (
        <>
          {openPatch ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={(event) => openPatch(patch, event.currentTarget)}
            >
              Open turn patch
            </Button>
          ) : (
            <details
              onToggle={(event) => setExpanded(event.currentTarget.open)}
            >
              <summary>Diff</summary>
              {expanded && (
                <div className="message__turn-diff">
                  <LazyBoundary
                    load={loadTurnDiff}
                    pending={<SkeletonBlock />}
                    componentProps={{ target: patch }}
                  />
                </div>
              )}
            </details>
          )}
          <CheckpointRestoreButton
            sessionId={sessionId}
            turnId={turnId}
            undoTurn
            canMutate={canMutate}
            redesigned={redesigned}
          />
        </>
      )}
      {!redesigned && canMutate && (
        <CheckpointRestoreButton
          sessionId={sessionId}
          turnId={turnId}
          canMutate={canMutate}
        />
      )}
    </>
  );
}
