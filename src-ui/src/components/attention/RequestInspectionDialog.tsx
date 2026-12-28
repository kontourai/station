import type {
  AttentionRequestInspection,
  AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import { eventRequestInstance } from '@kontourai/station-contracts/attention-request-instance';
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import { useApiQuery, useQueryClient } from '@kontourai/station-sdk';
import { loadApprovalContent } from '@kontourai/station-sdk/runtime-event-content';
import {
  APPROVAL_SESSION_GRANTS_MENU_LABEL,
  approvalDecisionLayout,
} from '@kontourai/station-shared/input-request';
import { useMutation, useMutationState } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useCaptureInboxDecision } from '../../hooks/useRecordInboxDecision';
import { userFacingErrorMessage } from '../../utils/errorText';
import { somebodyElsesPart } from '../../utils/stationFailure';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import {
  type ExactApprovalChoice,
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
import { StationAway, useAwayFor } from './station-away';
import './RequestInspectionDialog.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';

import { GuardianApprovalReason } from './GuardianApprovalReason';

/** What an exact-request answer did: allowed once, allowed for the session, or denied. */
export type ExactRequestDecision = ExactApprovalChoice['decision'];

/** The receipt sentence for a confirmed exact-request answer. */
export function exactDecisionReceipt(decision: ExactRequestDecision): string {
  return decision === 'accept'
    ? 'Allowed once.'
    : decision === 'acceptForSession'
      ? 'Allowed for this session.'
      : 'Denied.';
}

/** A published choice this surface can send (every one but `cancel`). */
export type ExactDecisionChoice = Exclude<
  AllowedApprovalDecision,
  { decision: 'cancel' }
>;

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
  const away = useAwayFor(inspection);
  // What was read stays on screen while the Station is away.
  const held = away && inspection.isFetchedAfterMount && !!inspection.data;
  const query = {
    ...inspection,
    data:
      held ||
      (inspection.isFetchedAfterMount &&
        inspection.status === 'success' &&
        !inspection.isFetching)
        ? inspection.data
        : undefined,
    isError: inspection.isError && !held,
    isLoading:
      !held &&
      (!inspection.isFetchedAfterMount ||
        inspection.isLoading ||
        inspection.isFetching),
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
    content.data &&
    (away || (content.isSuccess && !content.isFetching)) &&
    content.data.binding.requestEventId === reference.requestEventId &&
    content.data.viewedContentDigest === digest
      ? content.data
      : undefined;
  const canApprove = digest === undefined || loadedContent !== undefined;
  /** All of it is on its way, and may be longer than what is here now. */
  const contentLoading =
    !!digest && open?.canRespond === true && content.isFetching;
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
    mutationFn: async (choice: ExactApprovalChoice) => {
      if (!authority.isCurrent())
        throw new Error(
          'Station authorization changed. Close and inspect the request again.',
        );
      // Every allow (once or for the session) is bound to the full content.
      const allows = choice.decision !== 'decline';
      if (allows && !currentContentMatches())
        throw new Error('Load the full request before allowing it.');
      const publishDecision = captureDecision(instanceKey, authority);
      const result = await answer.exact(
        reference,
        choice,
        authority,
        allows ? loadedContent?.viewedContentDigest : undefined,
      );
      if (
        requireConfirmedReceipt &&
        !isAcceptedRequestReceipt(result.receipt, reference.threadId)
      )
        throw new Error('Check the chat for the request outcome.');
      return { ...result, publishDecision };
    },
    onError: (error) => {
      const cache = queryClient.getMutationCache();
      for (const mutation of cache.findAll({ mutationKey, exact: true })) {
        // Nothing was decided, so nothing is uncertain: Deny stays open.
        if (somebodyElsesPart(error)) {
          inFlight.current = false;
          cache.remove(mutation);
          continue;
        }
        // Preserve only uncertain attempt identity, not this dialog's callbacks.
        mutation.setOptions({
          mutationKey,
          gcTime: Infinity,
          meta: { isAuthorityCurrent: authority.isCurrent },
        });
      }
    },
    onSuccess: (result, choice) => {
      if (requireConfirmedReceipt && authority.isCurrent()) {
        onConfirmed?.(choice.decision);
        void queryClient.invalidateQueries({
          queryKey: [
            'notifications',
            authority.apiBase,
            authority.authorityKey,
          ],
        });
      }
      if (isAcceptedRequestReceipt(result.receipt, reference.threadId))
        result.publishDecision(exactDecisionReceipt(choice.decision));
      void queryClient.invalidateQueries({ queryKey: ['attention'] });
    },
  });
  /** Why nobody can approve here. Denying still works. */
  const elses = somebodyElsesPart(response.error);
  /**
   * Send one of the choices this read published. The choice is matched again
   * against the latest inspection (id, decision and grant scope), and what is
   * sent is that published choice, never a caller's guess.
   */
  const decide = (choice: ExactDecisionChoice) => {
    const published =
      query.data?.state === 'open'
        ? query.data.allowedDecisions?.find(
            (option): option is ExactDecisionChoice =>
              option.decision !== 'cancel' &&
              option.id === choice.id &&
              option.decision === choice.decision &&
              option.sessionGrantScope === choice.sessionGrantScope,
          )
        : undefined;
    if (
      away ||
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
      (response.isError && !elses) ||
      query.isError ||
      query.isFetching ||
      checking ||
      !current ||
      !answer.answerAllowed ||
      query.data?.state !== 'open' ||
      !query.data.canRespond ||
      query.data.requiresAnswers ||
      !published ||
      (published.decision !== 'decline' && !currentContentMatches()) ||
      !answer.choiceAllowed(published)
    )
      return;
    inFlight.current = true;
    response.mutate({
      decision: published.decision,
      ...(published.sessionGrantScope
        ? { sessionGrantScope: published.sessionGrantScope }
        : {}),
    });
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
    !away &&
    !attempted &&
    !capacityReached &&
    !response.isPending &&
    (!response.isError || !!elses) &&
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
    away,
    canDecide,
    canApprove: canApprove && !elses,
    contentLoading,
    contentPreview,
    contentUnavailable: !!digest && !canApprove && !content.isFetching,
    capacityReached,
    checking,
    current,
    decide,
    elses,
    query,
    receiptId,
    recheck,
    response,
    result,
  };
}

/**
 * The exact request's decisions, placed as every approval surface places them
 * (`approvalDecisionLayout`, the chat card's `DecisionActionRow` and the
 * toast): Deny, Allow once, and one "Allow for this session" menu holding
 * each session grant the request published. Every allow, once or for the
 * session, waits for the full request content; Deny never does.
 */
function ExactDecisionActions({
  decision,
  answer,
  size,
  className,
}: {
  decision: ReturnType<typeof useExactRequestDecision>;
  answer: ReturnType<typeof useApprovalAnswering>;
  size?: 'sm';
  className?: string;
}) {
  const { result, response } = decision;
  if (result?.state !== 'open') return null;
  const choices = (result.allowedDecisions ?? []).filter(
    (choice): choice is ExactDecisionChoice => choice.decision !== 'cancel',
  );
  const layout = approvalDecisionLayout({ kind: 'decision', options: choices });
  const choiceFor = (option: { id: string }) =>
    choices.find((choice) => choice.id === option.id);
  const once = layout.once && choiceFor(layout.once);
  const deny = layout.deny && choiceFor(layout.deny);
  const sent = response.variables;
  const pending = response.isPending;
  const allowDisabled = !decision.canDecide || !decision.canApprove;
  return (
    <ActionRow
      className={
        className
          ? `exact-request-decisions ${className}`
          : 'exact-request-decisions'
      }
      overflowLabel={APPROVAL_SESSION_GRANTS_MENU_LABEL}
      secondary={
        deny ? (
          <Button
            variant="danger"
            size={size}
            disabled={!decision.canDecide}
            pending={pending && sent?.decision === 'decline'}
            pendingLabel="Denying…"
            onClick={() => decision.decide(deny)}
          >
            {deny.label}
          </Button>
        ) : undefined
      }
      primary={
        once ? (
          <Button
            variant="primary"
            size={size}
            disabled={allowDisabled}
            // A session grant is an allow too; its menu item cannot show
            // progress, so the primary allow carries it (as on the chat card).
            pending={pending && sent?.decision !== 'decline'}
            pendingLabel="Allowing…"
            onClick={() => decision.decide(once)}
          >
            {once.label}
          </Button>
        ) : undefined
      }
      overflow={layout.sessionGrants.flatMap((option) => {
        const choice = choiceFor(option);
        return choice
          ? [
              {
                key: choice.id,
                label: choice.label,
                disabled: allowDisabled || !answer.choiceAllowed(choice),
                onSelect: () => decision.decide(choice),
              },
            ]
          : [];
      })}
    />
  );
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
  const decision = useExactRequestDecision(reference, authority, answer);
  const {
    attempted,
    canApprove,
    contentPreview,
    contentUnavailable,
    capacityReached,
    checking,
    current,
    elses,
    query,
    receiptId,
    recheck,
    response,
    result,
  } = decision;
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
        <StationAway />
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
        ) : response.isError && !elses ? null : result?.state === 'open' ? (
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
            <details className="editor-disclosure">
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
                <ExactDecisionActions decision={decision} answer={answer} />
              </ResponsiveSurfaceActions>
            )}
          </>
        ) : result ? (
          <p role="status">{result.message}</p>
        ) : null}
        {response.isError && current ? (
          <ErrorState
            variant="compact"
            title={elses ? 'Not approved' : "Couldn't confirm the decision"}
            description={elses ?? userFacingErrorMessage(response.error)}
            action={
              elses ? undefined : (
                <Button disabled={checking} onClick={recheck}>
                  Check request again
                </Button>
              )
            }
          />
        ) : null}
      </div>
    </Dialog>
  );
}
