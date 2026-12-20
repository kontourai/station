import type {
  AttentionRequestInspection,
  AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import { eventRequestInstance } from '@kontourai/station-contracts/attention-request-instance';
import { useApiQuery, useQueryClient } from '@kontourai/station-sdk';
import { loadApprovalContent } from '@kontourai/station-sdk/runtime-event-content';
import { useMutation, useMutationState } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useCaptureInboxDecision } from '../../hooks/useRecordInboxDecision';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import {
  isAcceptedRequestReceipt,
  useApprovalAnswering,
} from '../conversation/useApprovalAnswering';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import { ResponsiveSurfaceActions } from '../ResponsiveDialogSurface';
import {
  ErrorState,
  ReadFailure,
  SkeletonList,
  useRetainedReadFailure,
} from '../state';
import '../InlineLink.css';
import './RequestInspectionDialog.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';

import { GuardianApprovalReason } from './GuardianApprovalReason';

export type ExactRequestDecision = 'accept' | 'decline';

const loadAutomationRequestMarker = () => import('../AutomationRequestMarker');

export function AutomationRequestMarker(
  props: Parameters<typeof import('../AutomationRequestMarker').default>[0],
) {
  return (
    <LazyBoundary
      load={loadAutomationRequestMarker}
      componentProps={props}
      pending={null}
    />
  );
}

type CapturedAuthority = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

/**
 * The exact-request decision, shared by the inspection dialog and the inbox's
 * inline approval row so both answer through ONE guarded path: a decision is
 * sent only for the request version this read inspected, at most once per
 * exact event, never while an earlier attempt's outcome is uncertain, and
 * never after the authority that read it has changed.
 */
export function useExactRequestDecision(
  reference: AttentionRequestReference,
  authority: CapturedAuthority,
  answer: ReturnType<typeof useApprovalAnswering>,
  requireConfirmedReceipt = false,
  onConfirmed?: (decision: ExactRequestDecision) => void,
  instanceKey = eventRequestInstance(reference.requestEventId),
) {
  const captureDecision = useCaptureInboxDecision();
  const current = authority.isCurrent();
  const inspectionKey = answer.inspectionKey(reference, authority);
  const inspection = useApiQuery(
    [...inspectionKey],
    (signal) => answer.inspect(reference, authority, signal),
    {
      enabled: current,
      staleTime: 0,
      refetchOnMount: 'always',
      retry: false,
      cancelWhenInactive: true,
      gcTime: 30_000,
    },
  );
  const query = {
    ...inspection,
    data:
      inspection.isFetchedAfterMount &&
      inspection.status === 'success' &&
      !inspection.isFetching
        ? inspection.data
        : undefined,
    isLoading:
      !inspection.isFetchedAfterMount ||
      inspection.isLoading ||
      inspection.isFetching,
  };
  const queryClient = useQueryClient();
  const inFlight = useRef(false);
  const [checking, setChecking] = useState(false);
  const [inspectionBase, inspectionAuthority] = inspectionKey.slice(1, 3);
  const open = query.data?.state === 'open' ? query.data : undefined;
  const digest = open?.approvalContentDigest;
  const content = useApiQuery(
    [
      'exact-approval-content',
      inspectionBase,
      inspectionAuthority,
      reference.threadId,
      reference.requestId,
      reference.requestEventId,
      digest ?? null,
    ],
    (signal) =>
      loadApprovalContent(
        inspectionBase,
        reference.threadId,
        reference.requestId,
        { requestScope: authority, signal },
      ),
    { enabled: current && !!digest && open?.canRespond === true, retry: false },
  );
  const loadedContent =
    digest &&
    content.isSuccess &&
    !content.isFetching &&
    content.data.binding.requestEventId === reference.requestEventId &&
    content.data.viewedContentDigest === digest
      ? content.data
      : undefined;
  const canApprove = digest === undefined || loadedContent !== undefined;
  const currentContentMatches = () => {
    const latest =
      queryClient.getQueryData<AttentionRequestInspection>(inspectionKey);
    return (
      canApprove &&
      latest?.state === 'open' &&
      latest.approvalContentDigest === digest
    );
  };
  const contentPreview =
    loadedContent && loadedContent.request.method === 'request.opened'
      ? JSON.stringify(
          {
            description: loadedContent.request.description,
            request: loadedContent.request.payload,
            toolArguments: loadedContent.bound.flatMap((event) =>
              event.method === 'tool.started' ? [event.arguments] : [],
            ),
          },
          null,
          2,
        )
      : undefined;

  const mutationKey = [
    'attention-request-response',
    inspectionBase,
    inspectionAuthority,
    reference.threadId,
    reference.requestId,
    reference.requestEventId,
  ] as const;
  const attempts = useMutationState({
    filters: { mutationKey, exact: true },
    select: (mutation) => mutation.state.status,
  });
  const uncertain = useMutationState({
    filters: { mutationKey: mutationKey.slice(0, 3) },
    select: (mutation) => mutation.state.status === 'error',
  });
  const capacityReached = uncertain.filter(Boolean).length >= 64;
  useEffect(() => {
    const cache = queryClient.getMutationCache();
    for (const mutation of cache.findAll({
      mutationKey: ['attention-request-response'],
    })) {
      const isCurrent = mutation.meta?.isAuthorityCurrent;
      if (typeof isCurrent === 'function' && !isCurrent())
        cache.remove(mutation);
    }
    return () => {
      if (!authority.isCurrent()) {
        for (const mutation of cache.findAll({
          mutationKey: [
            'attention-request-response',
            inspectionBase,
            inspectionAuthority,
          ],
        }))
          cache.remove(mutation);
      } else {
        for (const mutation of cache.findAll({
          mutationKey: [
            'attention-request-response',
            inspectionBase,
            inspectionAuthority,
            reference.threadId,
            reference.requestId,
            reference.requestEventId,
          ],
          exact: true,
        })) {
          if (mutation.state.status === 'error')
            mutation.setOptions({
              mutationKey: mutation.options.mutationKey,
              gcTime: Infinity,
              meta: { isAuthorityCurrent: authority.isCurrent },
            });
        }
      }
    };
  }, [queryClient, authority, reference, inspectionBase, inspectionAuthority]);
  useEffect(() => {
    if (query.data?.state !== 'resolved' && query.data?.state !== 'changed')
      return;
    const cache = queryClient.getMutationCache();
    for (const mutation of cache.findAll({
      mutationKey: [
        'attention-request-response',
        inspectionBase,
        inspectionAuthority,
        reference.threadId,
        reference.requestId,
        reference.requestEventId,
      ],
      exact: true,
    })) {
      if (mutation.state.status === 'error') cache.remove(mutation);
    }
  }, [query.data, queryClient, reference, inspectionBase, inspectionAuthority]);
  const attempted = attempts.some((status) => status !== 'idle');
  const response = useMutation({
    mutationKey,
    meta: {
      isAuthorityCurrent: authority.isCurrent,
      inboxAuthorityKey: authority.authorityKey,
      inboxApiBase: authority.apiBase,
      inboxRequestInstanceKey: instanceKey,
    },
    mutationFn: async (decision: ExactRequestDecision) => {
      if (!authority.isCurrent())
        throw new Error(
          'Station authorization changed. Close and inspect the request again.',
        );
      if (decision === 'accept' && !currentContentMatches())
        throw new Error('Load the full request before allowing it.');
      const publishDecision = captureDecision(instanceKey, authority);
      const result = await answer.exact(
        reference,
        decision,
        authority,
        decision === 'accept' ? loadedContent?.viewedContentDigest : undefined,
      );
      if (
        requireConfirmedReceipt &&
        !isAcceptedRequestReceipt(result.receipt, reference.threadId)
      )
        throw new Error('Check the chat for the request outcome.');
      return { ...result, publishDecision };
    },
    onError: () => {
      for (const mutation of queryClient
        .getMutationCache()
        .findAll({ mutationKey, exact: true })) {
        // Preserve only uncertain attempt identity, not this dialog's callbacks.
        mutation.setOptions({
          mutationKey,
          gcTime: Infinity,
          meta: { isAuthorityCurrent: authority.isCurrent },
        });
      }
    },
    onSuccess: (result, decision) => {
      if (requireConfirmedReceipt && authority.isCurrent()) {
        onConfirmed?.(decision);
        void queryClient.invalidateQueries({
          queryKey: [
            'notifications',
            authority.apiBase,
            authority.authorityKey,
          ],
        });
      }
      if (isAcceptedRequestReceipt(result.receipt, reference.threadId))
        result.publishDecision(
          decision === 'accept' ? 'Allowed once.' : 'Denied.',
        );
      void queryClient.invalidateQueries({ queryKey: ['attention'] });
    },
  });
  const decide = (decision: 'accept' | 'decline') => {
    if (
      inFlight.current ||
      attempted ||
      queryClient
        .getMutationCache()
        .findAll({ mutationKey, exact: true })
        .some((mutation) => mutation.state.status !== 'idle') ||
      capacityReached ||
      queryClient
        .getMutationCache()
        .findAll({ mutationKey: mutationKey.slice(0, 3) })
        .filter(
          (mutation) =>
            mutation.state.status === 'error' ||
            mutation.state.status === 'pending',
        ).length >= 64 ||
      response.isError ||
      query.isError ||
      query.isFetching ||
      checking ||
      !current ||
      !answer.answerAllowed ||
      query.data?.state !== 'open' ||
      !query.data.canRespond ||
      query.data.requiresAnswers ||
      (decision === 'accept' && !currentContentMatches()) ||
      !query.data.allowedDecisions?.some(
        (choice) => choice.decision === decision,
      )
    )
      return;
    inFlight.current = true;
    response.mutate(decision);
  };
  const result = query.data;
  const receipt = response.data?.receipt;
  const receiptId =
    receipt &&
    typeof receipt === 'object' &&
    'commandId' in receipt &&
    typeof receipt.commandId === 'string'
      ? receipt.commandId
      : undefined;
  const recheck = (): Promise<'settled' | 'pending'> => {
    if (checking || !authority.isCurrent()) return Promise.resolve('pending');
    setChecking(true);
    return query
      .refetch()
      .then((fresh): 'settled' | 'pending' => {
        if (authority.isCurrent() && fresh.isSuccess && fresh.data) {
          response.reset();
          if (
            fresh.data.state === 'resolved' ||
            fresh.data.state === 'changed'
          ) {
            for (const mutation of queryClient
              .getMutationCache()
              .findAll({ mutationKey, exact: true }))
              queryClient.getMutationCache().remove(mutation);
          }
          return 'settled';
        }
        return 'pending';
      })
      .finally(() => setChecking(false));
  };
  /** Whether `decide` would send right now; the buttons' enabled state. */
  const canDecide =
    !attempted &&
    !capacityReached &&
    !response.isPending &&
    !response.isError &&
    !query.isError &&
    !query.isFetching &&
    !checking &&
    current &&
    answer.answerAllowed &&
    query.data?.state === 'open' &&
    query.data.canRespond &&
    !query.data.requiresAnswers;
  return {
    attempted,
    canDecide,
    canApprove,
    contentPreview,
    contentUnavailable: !!digest && !canApprove && !content.isFetching,
    capacityReached,
    checking,
    current,
    decide,
    query,
    receiptId,
    recheck,
    response,
    result,
  };
}

export function RequestInspectionDialog({
  reference,
  authority,
  openHref,
  onClose,
}: {
  reference: AttentionRequestReference;
  authority: CapturedAuthority;
  openHref?: string;
  onClose: () => void;
}) {
  useDecisionSurface('request-inspection-dialog');
  const answer = useApprovalAnswering(authority.apiBase);
  const {
    attempted,
    canApprove,
    contentPreview,
    contentUnavailable,
    capacityReached,
    checking,
    current,
    decide,
    query,
    receiptId,
    recheck,
    response,
    result,
  } = useExactRequestDecision(reference, authority, answer);
  // Retry is offered when the failure says retrying can help; a refusal that
  // needs a sign-in offers none (describeStationFailure decides).
  const failure = useRetainedReadFailure(query);
  return (
    <Dialog
      title="Inspect request"
      closeLabel="Close request inspection"
      onClose={onClose}
      footer={
        <>
          {openHref ? (
            <a
              className="inline-link request-inspection-session"
              href={openHref}
            >
              Open chat
            </a>
          ) : null}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="request-inspection-body">
        <AutomationRequestMarker
          threadId={reference.threadId}
          authority={authority}
        />
        {!current ? (
          <p role="alert">
            Station authorization changed. Close and inspect the request again.
          </p>
        ) : failure ? (
          <ReadFailure
            thing="this request"
            failure={failure}
            onRetry={() => {
              void query.refetch();
            }}
          />
        ) : query.isLoading ? (
          <SkeletonList count={3} label="Checking the exact request" />
        ) : response.isSuccess ? (
          <div role="status">
            <p>Decision accepted.</p>
            {receiptId ? (
              <p>
                Receipt: <code>{receiptId}</code>
              </p>
            ) : null}
          </div>
        ) : response.isError ? null : result?.state === 'open' ? (
          <>
            <h3>{result.title}</h3>
            <GuardianApprovalReason reason={result.guardianReason} />
            {result.body ? (
              <p className="request-inspection-detail">{result.body}</p>
            ) : null}
            {contentPreview ? (
              <section
                className="request-inspection-full-content"
                aria-label="Full request content"
              >
                <pre>{contentPreview}</pre>
              </section>
            ) : result.approvalContentDigest && !canApprove ? (
              <p role="status">
                {contentUnavailable
                  ? 'Open the chat to load the full request.'
                  : 'Loading the full request…'}
              </p>
            ) : null}
            <details>
              <summary>Request identity</summary>
              <dl className="request-inspection-identity">
                <dt>Engine</dt>
                <dd>{result.provider}</dd>
                <dt>Opened event</dt>
                <dd>{reference.requestEventId}</dd>
                <dt>Session</dt>
                <dd>{reference.threadId}</dd>
                <dt>Request</dt>
                <dd>{reference.requestId}</dd>
                <dt>Opened</dt>
                <dd>{result.openedAt}</dd>
              </dl>
            </details>
            {result.requiresAnswers ? (
              <p>Respond to this request in the chat.</p>
            ) : !result.canRespond ? (
              <p role="status">This chat can’t answer the request right now.</p>
            ) : capacityReached ? (
              <p role="status">
                Too many decisions are still unconfirmed. Check them in their
                chats first.
              </p>
            ) : attempted ? (
              <p role="status">
                A decision was already tried. Check its outcome in the chat.
              </p>
            ) : (
              <ResponsiveSurfaceActions className="request-inspection-actions">
                {(result.allowedDecisions ?? [])
                  .slice()
                  .reverse()
                  .map((choice) => {
                    const kind = choice.decision;
                    if (kind !== 'accept' && kind !== 'decline') return null;
                    return (
                      <Button
                        key={kind}
                        variant={kind === 'accept' ? 'primary' : 'secondary'}
                        disabled={
                          response.isPending ||
                          response.isError ||
                          (kind === 'accept' && !canApprove)
                        }
                        onClick={() => decide(kind)}
                      >
                        {choice.label}
                      </Button>
                    );
                  })}
              </ResponsiveSurfaceActions>
            )}
          </>
        ) : result ? (
          <p role="status">{result.message}</p>
        ) : null}
        {response.isError && current ? (
          <ErrorState
            variant="compact"
            title="Couldn't confirm the decision"
            description={userFacingErrorMessage(response.error)}
            action={
              <Button disabled={checking} onClick={recheck}>
                Check request again
              </Button>
            }
          />
        ) : null}
      </div>
    </Dialog>
  );
}
