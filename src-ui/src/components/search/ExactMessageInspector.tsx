import type { UnifiedSearchMessagePageRequest } from '@kontourai/station-contracts/unified-search';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { Button } from '../Button';
import { LazyMarkdown } from '../chat/LazyMarkdown';
import { Dialog } from '../Dialog';
import { ErrorState, SkeletonBlock } from '../state';

export function ExactMessageInspector({
  locator,
  scope,
  onClose,
  onBack,
  returnFocusTarget,
}: {
  locator: UnifiedSearchMessagePageRequest;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  onClose: () => void;
  onBack: () => void;
  returnFocusTarget?: HTMLElement;
}) {
  const { chatFontSize } = useDeviceSettings();
  const [cursors, setCursors] = useState<Array<string | undefined>>([
    undefined,
  ]);
  const continuation = cursors.at(-1);
  const request = {
    sessionId: locator.sessionId,
    matchedEventId: locator.matchedEventId,
    ...(continuation ? { continuation } : {}),
  };
  const queryKey = [
    'exact-search-message',
    scope.apiBase,
    scope.authorityKey,
    request,
  ];
  const client = useQueryClient();
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const ownedQuery = client.getQueryCache().find({ queryKey, exact: true });
      const ownedRequest = ownedQuery?.promise;
      try {
        const { readSearchMessage } = await import(
          '@kontourai/station-sdk/client'
        );
        if (signal.aborted || !scope.isCurrent())
          throw new Error('Search authority unavailable');
        return await readSearchMessage(scope.apiBase, request, {
          requestScope: scope,
          signal,
        });
      } catch (error) {
        if (
          ownedRequest &&
          ownedQuery?.promise === ownedRequest &&
          client.getQueryCache().find({ queryKey, exact: true }) === ownedQuery
        )
          ownedQuery.setState({ data: undefined });
        throw error;
      }
    },
    enabled: scope.isCurrent(),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  const page =
    scope.isCurrent() &&
    query.isFetchedAfterMount &&
    !query.isFetching &&
    !query.isError &&
    query.data?.state === 'available'
      ? query.data.page
      : undefined;
  const contentRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (page) contentRef.current?.focus({ preventScroll: true });
  }, [page]);
  return (
    <Dialog
      title="Matched message"
      returnFocusTarget={returnFocusTarget}
      panelClassName="matched-message"
      subtitle={
        page && (
          <span role="status">
            {page.role === 'user' ? 'User message' : 'Agent message'}
            {' · Read-only'}
            {(continuation || page.nextContinuation) &&
              ` · Text page ${cursors.length}`}
            {page.assignedAgentId && (
              <span className="matched-message__agent">
                Agent: {page.assignedAgentId}
              </span>
            )}
          </span>
        )
      }
      closeLabel="Close matched message"
      onClose={onClose}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onBack}>
            Back to search
          </Button>
          {cursors.length > 1 && (
            <Button
              variant="secondary"
              onClick={() => setCursors((value) => value.slice(0, -1))}
            >
              Previous page
            </Button>
          )}
          {page?.nextContinuation && (
            <Button
              variant="secondary"
              onClick={() =>
                setCursors((value) => [...value, page.nextContinuation])
              }
            >
              Next page
            </Button>
          )}
        </>
      }
    >
      {query.isFetching && scope.isCurrent() ? (
        <SkeletonBlock count={2} label="Reading exact message" />
      ) : page ? (
        <section
          ref={contentRef}
          className="matched-message__text"
          style={{ fontSize: chatFontSize ?? undefined }}
          tabIndex={-1}
          aria-label="Exact matched message"
          data-search-event-id={page.matchedEventId}
        >
          <LazyMarkdown>{page.text}</LazyMarkdown>
        </section>
      ) : (
        <ErrorState
          title="Message unavailable"
          action={
            scope.isCurrent() &&
            query.data?.state !== 'not-found' && (
              <Button onClick={() => void query.refetch()}>Retry</Button>
            )
          }
          description="Couldn't open this message. You may no longer have access to it."
        />
      )}
      <details>
        <summary>Details</summary>
        <dl>
          <dt>Session</dt>
          <dd>
            <code>{locator.sessionId}</code>
          </dd>
          <dt>Event</dt>
          <dd>
            <code>{locator.matchedEventId}</code>
          </dd>
        </dl>
      </details>
    </Dialog>
  );
}
