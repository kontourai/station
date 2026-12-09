import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { QueryClientContext } from '@tanstack/react-query';
import { useCallback, useContext } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

type Scope = ReturnType<typeof useHostRequestAuthorityScope>;

export function useCaptureInboxDecision() {
  const client = useContext(QueryClientContext);
  return useCallback(
    (key: string, scope: Scope, item?: AttentionItem) => {
      if (!client || !scope?.isCurrent()) return (_label: string) => {};
      const overlay = import('../components/notifications/inbox-receipts');
      return (label: string) => {
        const attentionReadAt = client.getQueryState([
          'attention',
          scope.apiBase,
          scope.authorityKey,
        ])?.dataUpdatedAt;
        void overlay.then(({ scopedInboxReceipts }) => {
          if (scope.isCurrent())
            scopedInboxReceipts(
              client,
              scope.apiBase,
              scope.authorityKey,
            ).record(key, label, item, attentionReadAt);
        });
      };
    },
    [client],
  );
}

export function useRecordInboxDecision() {
  const capture = useCaptureInboxDecision();
  const scope = useHostRequestAuthorityScope();
  return (key: string, label: string, item?: AttentionItem) => {
    const record = capture(key, scope, item);
    return () => record(label);
  };
}

/** A mutation promise survives its last observer. UI callbacks still follow the card. */
export function publishInboxDecision<T>(
  mutation: Promise<T>,
  accept?: (result: T) => void,
) {
  void mutation.then(accept, () => {});
}
