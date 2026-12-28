import {
  approvalRefusalRemedy,
  awaitsAccessChoice,
  defaultKeptScope,
  elevatedLabels,
  keptScopeForApproval,
  MatchNumberField,
  RequestedScopeChecklist,
  requestedScopeTokens,
  ShareMachineLoadChoice,
} from '@kontourai/station-connect';
import {
  confirmDeviceLogin,
  ownLoginWarning,
} from '@kontourai/station-connect/device-owner-card';
import type { DevicePairingAttentionItem } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { MATCH_NUMBER_PATTERN } from '@kontourai/station-contracts/environment-security';
import { pairingApprovalCopy } from '@kontourai/station-contracts/pairing-copy';
import {
  pairingLoginCopy,
  pairingLoginRefusal,
} from '@kontourai/station-contracts/pairing-login-copy';
import {
  DevicePairingRequestActionError,
  StationStepUpRequiredError,
  useConfirmDevicePairingRequestMutation,
  useDenyDevicePairingRequestMutation,
} from '@kontourai/station-sdk';
import { operatorCliCommand } from '@kontourai/station-shared/ports';
import { useEffect, useId, useRef, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import {
  publishInboxDecision,
  useRecordInboxDecision,
} from '../../hooks/useRecordInboxDecision';
import { consentReviewUrl } from '../../utils/consentReviewUrl';
import { describeStationFailure } from '../../utils/stationFailure';
import { ConfirmWithPasskey } from '../../views/station/ConfirmWithPasskey';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { PageCallout } from '../PageCallout';
import './AccessRequestReview.css';

export function AccessRequestReview({
  request,
  pendingCount,
  requestIsPending = true,
  onClose,
  operatorCli = operatorCliCommand(),
}: {
  request: DevicePairingAttentionItem;
  pendingCount: number;
  requestIsPending?: boolean;
  onClose: () => void;
  operatorCli?: string;
}) {
  const { apiBase } = useApiBase();
  const stationName = useThisStationName() ?? 'The Station';
  const confirm = useConfirmDevicePairingRequestMutation(apiBase);
  const deny = useDenyDevicePairingRequestMutation(apiBase);
  const requestId = request.source.requestId;
  const recordDecision = useRecordInboxDecision();
  const requested = request.requestedScope ?? request.delegationScope ?? '';
  const [kept, setKept] = useState(() =>
    request.unchosenScope
      ? new Set(requestedScopeTokens(request.unchosenScope))
      : defaultKeptScope(requested),
  );
  const [answer, setAnswer] = useState<boolean>();
  const [shareLoad, setShareLoad] = useState(true);
  const [mode, setMode] = useState(request.numberEntry ?? 'here');
  const [number, setNumber] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [result, setResult] = useState<'mismatch' | 'stale' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const firstChoice = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const formId = useId();
  const pending = useRef(requestIsPending);
  const viewResult = result ?? (requestIsPending ? null : 'stale');
  const login = request.requesterLogin;
  const ask = request.deviceOwner === 'ask' && mode === 'here';
  const needsAnswer = ask && answer === undefined;
  const canApprove =
    (request.viewerCanApprove ?? request.viewerCanDecide) &&
    request.deviceOwner !== 'operator-required' &&
    !(
      mode === 'passkey-page' &&
      (request.deviceOwner === 'ask' || request.deviceOwner === 'person')
    );
  const canDeny = request.viewerCanDeny ?? request.viewerCanDecide;
  const busy = confirm.isPending || deny.isPending;
  const scope = request.requestedScope
    ? keptScopeForApproval(request.requestedScope, kept)
    : undefined;
  const stepUp =
    confirm.error instanceof StationStepUpRequiredError ? confirm.error : null;
  const reviewUrl = stepUp
    ? consentReviewUrl(apiBase, stepUp.transaction.reviewUrl)
    : undefined;
  const signInUrl =
    confirm.error instanceof DevicePairingRequestActionError
      ? consentReviewUrl(apiBase, confirm.error.signInUrl)
      : undefined;

  useEffect(() => {
    pending.current = requestIsPending;
    if (!requestIsPending) setNumber('');
    return () => {
      pending.current = false;
    };
  }, [requestIsPending]);

  useEffect(() => {
    if (viewResult === 'stale') heading.current?.focus();
  }, [viewResult]);

  useEffect(() => {
    if (mode === 'here' && fieldError) input.current?.focus();
  }, [mode, fieldError]);

  function onFailure(
    failure: unknown,
    action: 'approve' | 'deny',
    staged: boolean,
  ) {
    if (failure instanceof StationStepUpRequiredError) {
      setNumber('');
      return;
    }
    if (failure instanceof DevicePairingRequestActionError) {
      if (
        failure.code === 'match_number_on_passkey_page' &&
        !staged &&
        pending.current
      ) {
        setNumber('');
        setMode('passkey-page');
        confirm.mutate(
          { requestId, scope, stage: true },
          {
            onSuccess: onClose,
            onError: (error) => onFailure(error, 'approve', true),
          },
        );
        return;
      }
      if (failure.code === 'match_number_required' && staged) {
        setMode('here');
        setFieldError(pairingApprovalCopy.incomplete);
        return;
      }
      if (
        failure.code === 'match_number_required' ||
        failure.code === 'match_number_invalid'
      ) {
        setFieldError(pairingApprovalCopy.incomplete);
        return;
      }
      if (failure.code === 'match_number_mismatch') {
        setNumber('');
        setResult('mismatch');
        return;
      }
      if (
        [404, 410].includes(failure.status) ||
        failure.code === 'request_decided' ||
        failure.code === 'offer_unavailable'
      ) {
        setNumber('');
        setResult('stale');
        return;
      }
      if (failure.status === 401) {
        setError(
          'This device’s access to this Station needs review. Reconnect it, then try again.',
        );
        return;
      }
      const refusal = pairingLoginRefusal(failure.code);
      if (refusal) {
        setError(refusal);
        return;
      }
      if (failure.status === 403 && action === 'approve') {
        setError(
          approvalRefusalRemedy({
            deviceName: request.deviceName,
            requestId,
            operatorCli,
            keptScope: scope,
            keptElevated: elevatedLabels(kept),
          }),
        );
        return;
      }
    }
    setError(describeStationFailure(failure).body);
  }

  function approve() {
    if (!canApprove || busy || viewResult || needsAnswer) return;
    if (awaitsAccessChoice(requested, kept)) return;
    if (mode === 'here' && !MATCH_NUMBER_PATTERN.test(number)) {
      setFieldError(fieldError ?? pairingApprovalCopy.incomplete);
      input.current?.focus();
      return;
    }
    setError(null);
    const staged = mode === 'passkey-page';
    const record = staged
      ? undefined
      : recordDecision(requestInstanceKey(request), 'Approved.');
    publishInboxDecision(
      confirm.mutateAsync(
        staged
          ? { requestId, scope, stage: true }
          : {
              requestId,
              scope,
              matchNumber: number,
              ...(ask || request.deviceOwner === 'person'
                ? { bindVerifiedIdentity: ask ? answer : true }
                : {}),
              ...(request.offersLoadSharing && shareLoad
                ? { shareMachineLoad: true as const }
                : {}),
            },
        {
          onSuccess: onClose,
          onError: (failure) => onFailure(failure, 'approve', staged),
        },
      ),
      record,
    );
  }

  if (reviewUrl && !viewResult)
    return (
      <ConfirmWithPasskey
        stationName={stationName}
        reviewUrl={reviewUrl}
        asksForNumber={request.deviceName}
        onClose={onClose}
      />
    );

  return (
    <Dialog
      title={
        request.requestKind === 'delegation'
          ? request.deviceName + ' asks to send work here'
          : request.deviceName + ' is asking to connect'
      }
      closeLabel={busy ? undefined : 'Close access request'}
      overlayClassName="responsive-sheet"
      onClose={onClose}
      dismissible={!busy}
      initialFocusRef={
        ask && canApprove ? firstChoice : mode === 'here' ? input : undefined
      }
      initialFocusPolicy={mode === 'here' && !viewResult ? 'always' : 'panel'}
      footer={
        viewResult ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            {canDeny && (
              <Button
                disabled={busy}
                onClick={() => {
                  setError(null);
                  const record = recordDecision(
                    requestInstanceKey(request),
                    'Denied.',
                  );
                  publishInboxDecision(
                    deny.mutateAsync(requestId, {
                      onSuccess: onClose,
                      onError: (failure) => onFailure(failure, 'deny', false),
                    }),
                    record,
                  );
                }}
              >
                Deny
              </Button>
            )}
            {canApprove && (
              <Button
                variant="primary"
                type="submit"
                form={formId}
                // Asked only for elevated access: one has to be chosen first.
                disabled={
                  busy || needsAnswer || awaitsAccessChoice(requested, kept)
                }
              >
                {mode === 'here' ? 'Approve' : 'Continue'}
              </Button>
            )}
          </>
        )
      }
    >
      {viewResult === 'mismatch' ? (
        <PageCallout
          tone="warning"
          calloutId="access-request-mismatch"
          ariaLabel={pairingApprovalCopy.mismatchTitle}
          title={pairingApprovalCopy.mismatchTitle}
          titleAs="h2"
          role="alert"
        >
          <p>{pairingApprovalCopy.mismatchMessage(request.deviceName)}</p>
        </PageCallout>
      ) : viewResult === 'stale' ? (
        <h2 tabIndex={-1} ref={heading}>
          {pairingApprovalCopy.decided}
        </h2>
      ) : (
        <form
          id={formId}
          className="access-request-review"
          onSubmit={(event) => {
            event.preventDefault();
            approve();
          }}
        >
          {pendingCount > 1 && (
            <p>
              {pendingCount} devices are asking right now. Type the number from{' '}
              {request.deviceName} only.
            </p>
          )}
          {login && <p>Asking as {login}</p>}
          {login &&
            !canApprove &&
            (request.deviceOwner === 'operator-required' ||
              mode === 'passkey-page') && (
              <p>{pairingLoginCopy.answerElsewhere}</p>
            )}
          {login && ask && canApprove && (
            <fieldset disabled={busy}>
              <legend>Whose device is this?</legend>
              <p>Your answer applies to everything under this sign-in.</p>
              {needsAnswer && <p>Choose whose device this is first.</p>}
              <label>
                <input
                  type="radio"
                  name={formId}
                  ref={firstChoice}
                  checked={answer === false}
                  onChange={() => setAnswer(false)}
                />
                This is my device
              </label>
              <label>
                <input
                  type="radio"
                  name={formId}
                  checked={answer === true}
                  onChange={() => setAnswer(true)}
                />
                <span>Somebody else’s device</span>
              </label>
              {answer === false && !request.ownerHostLogin && (
                <p>{confirmDeviceLogin(login)}</p>
              )}
              {answer === true && request.ownerHostLogin && (
                <p>{ownLoginWarning(login)}</p>
              )}
            </fieldset>
          )}
          {login && request.deviceOwner === 'person' && canApprove && (
            <p>This device will belong to {login}.</p>
          )}
          {canApprove && request.deviceOwner === 'operator' && !login && (
            <p>{pairingApprovalCopy.operatorDevice}</p>
          )}
          {canApprove &&
            (mode === 'here' ? (
              <MatchNumberField
                deviceName={request.deviceName}
                value={number}
                onChange={setNumber}
                error={fieldError}
                onError={setFieldError}
                inputRef={input}
                disabled={busy}
              />
            ) : (
              <p>
                Next, type the number {request.deviceName} shows on the passkey
                page.
              </p>
            ))}
          {requested ? (
            <RequestedScopeChecklist
              deviceName={request.deviceName}
              requestedScope={requested}
              kept={kept}
              onChange={setKept}
              disabled={busy}
              allowLimit={request.requestKind !== 'delegation'}
              ownDevice={
                request.ownDeviceActsAsOwner === true &&
                (request.deviceOwner === 'operator' ||
                  (ask && answer === false))
              }
            />
          ) : (
            <p>{request.body}</p>
          )}
          {request.offersLoadSharing && mode === 'here' && (
            <ShareMachineLoadChoice
              deviceName={request.deviceName}
              checked={shareLoad}
              onChange={setShareLoad}
              disabled={busy}
            />
          )}
          {stepUp && (
            <p role="alert">
              The Station sent an invalid confirmation address. Nothing was
              applied.
            </p>
          )}
          {signInUrl && (
            <p>
              <a href={signInUrl} target="_blank" rel="noopener noreferrer">
                Sign in as operator
              </a>
              , then return and approve again.
            </p>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </Dialog>
  );
}
