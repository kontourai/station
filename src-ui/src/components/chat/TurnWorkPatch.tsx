import { defaultStorage } from '@kontourai/station-connect';
import { readTurnPatchReview } from '@kontourai/station-sdk/client/checkpoint-restore';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { Button } from '../Button';
import { ObservedDiffPanel } from '../coding-layout/DiffPanel';
import { CheckGlyph } from '../icons/Glyph';
import { Empty, ErrorState, SkeletonList } from '../state';
import type { ChatTurnPatchTarget } from './ChatTurnPatchContext';

function ReviewMark({
  storageKey,
  revision,
  current,
}: {
  storageKey: string;
  revision: string;
  current: () => boolean;
}) {
  const [previous, setPrevious] = useState(() =>
    defaultStorage.get(storageKey),
  );
  const [failed, setFailed] = useState(false);
  const reviewed = previous === revision;
  return (
    <>
      <div className="turn-work__review">
        <span>
          {reviewed ? (
            <>
              <CheckGlyph /> Reviewed
            </>
          ) : previous ? (
            'Changed since review'
          ) : (
            'Observed patch'
          )}
        </span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            if (!current()) return;
            const saved = reviewed
              ? defaultStorage.remove(storageKey)
              : defaultStorage.set(storageKey, revision);
            if (saved) setPrevious(reviewed ? null : revision);
            setFailed(!saved);
          }}
        >
          {reviewed ? 'Undo review' : 'Mark reviewed'}
        </Button>
      </div>
      {failed && (
        <ErrorState
          variant="compact"
          title="Couldn’t save a review on this device"
        />
      )}
    </>
  );
}

export default function TurnWorkPatch({
  target,
  conversationId,
  historyRevision,
}: {
  target: ChatTurnPatchTarget;
  conversationId: string;
  historyRevision: number;
}) {
  const { apiBase, scope, sessionId, turnId, station } = target;
  const { namespace } = useAuthorityPersistence();
  const current = () => scope.isCurrent() && !!station?.isCurrent();
  const key = [
    'turn-work-review',
    scope.authorityKey,
    station?.runtimeKey,
    conversationId,
    sessionId,
    turnId,
    historyRevision,
  ];
  const query = useQuery({
    queryKey: key,
    enabled: current(),
    retry: false,
    refetchOnMount: 'always',
    queryFn: ({ signal }) =>
      readTurnPatchReview(apiBase, sessionId, turnId, scope, signal),
  });
  if (current() && query.isFetching)
    return <SkeletonList count={2} label="Loading turn patch" />;
  if (!current() || query.isError || !query.data?.revision)
    return (
      <ErrorState
        variant="compact"
        title="Turn patch unavailable"
        action={
          current() ? (
            <Button variant="secondary" onClick={() => void query.refetch()}>
              Retry
            </Button>
          ) : undefined
        }
      />
    );
  const { patch, revision } = query.data;
  const storageKey =
    namespace &&
    station?.authorityNamespace &&
    JSON.stringify([
      'station.turn-review.v1',
      namespace,
      station.authorityNamespace,
      station.binding.environmentId,
      conversationId,
      sessionId,
      turnId,
    ]);
  return (
    <>
      {storageKey && (
        <ReviewMark
          key={storageKey}
          storageKey={storageKey}
          revision={revision}
          current={current}
        />
      )}
      {patch ? (
        <ObservedDiffPanel
          diff={patch}
          observationKey={JSON.stringify([...key, revision])}
        />
      ) : (
        <Empty variant="compact" label="This patch is empty" />
      )}
    </>
  );
}
