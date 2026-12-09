import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { QueryClientContext } from '@tanstack/react-query';
import { useCallback, useContext } from 'react';
import { scopedInboxEvidence } from '../components/notifications/inbox-request-evidence';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

type Scope = ReturnType<typeof useHostRequestAuthorityScope>;

export function useCaptureInboxDecision() {
  const client = useContext(QueryClientContext);
  return useCallback(
    (request: AttentionItem | string, scope: Scope) => {
      if (!client || !scope?.isCurrent()) return () => {};
      const commit = scopedInboxEvidence(
        client,
        scope.apiBase,
        scope.authorityKey,
        false,
      )?.capture(request);
      return () => {
        if (scope.isCurrent()) commit?.();
      };
    },
    [client],
  );
}

export function useRecordInboxDecision() {
  const capture = useCaptureInboxDecision();
  const scope = useHostRequestAuthorityScope();
  return (request: AttentionItem | string) => capture(request, scope);
}

/** A mutation promise survives its last observer. UI callbacks still follow the card. */
export function publishInboxDecision<T>(
  mutation: Promise<T>,
  accept?: (result: T) => void,
) {
  void mutation.then(accept, () => {});
}
