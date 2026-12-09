import {
  approvalRefusalRemedy,
  defaultKeptScope,
  elevatedLabels,
  keptScopeForApproval,
  MatchNumberField,
  RequestedScopeChecklist,
} from '@kontourai/station-connect';
import type { DevicePairingAttentionItem } from '@kontourai/station-contracts/attention';
import { MATCH_NUMBER_PATTERN } from '@kontourai/station-contracts/environment-security';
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
  const requested = request.requestedScope ?? request.delegationScope ?? '';
  const [kept, setKept] = useState(() => defaultKeptScope(requested));
  const [mode, setMode] = useState(request.numberEntry ?? 'here');
  const [number, setNumber] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [result, setResult] = useState<'mismatch' | 'stale' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const formId = useId();
  const pending = useRef(requestIsPending);
  const viewResult = result ?? (requestIsPending ? null : 'stale');
  const canApprove = request.viewerCanApprove ?? request.viewerCanDecide;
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
    if (viewResult) heading.current?.focus();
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
        setFieldError('Type the number ' + request.deviceName + ' shows.');
        return;
      }
      if (
        failure.code === 'match_number_required' ||
        failure.code === 'match_number_invalid'
      ) {
        setFieldError('Type all six digits.');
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
    if (!canApprove || busy || viewResult) return;
    if (mode === 'here' && !MATCH_NUMBER_PATTERN.test(number)) {
      setFieldError('Type all six digits.');
      input.current?.focus();
      return;
    }
    setError(null);
    const staged = mode === 'passkey-page';
    confirm.mutate(
      staged
        ? { requestId, scope, stage: true }
        : { requestId, scope, matchNumber: number },
      {
        onSuccess: onClose,
        onError: (failure) => onFailure(failure, 'approve', staged),
      },
    );
  }

  if (reviewUrl && !viewResult)
    return (
      <ConfirmWithPasskey
        stationName={stationName}
        reviewUrl={reviewUrl}
        asksForNumber={request.deviceName}
        onCancel={onClose}
      />
    );

  return (
    <Dialog
      title={
        request.requestKind === 'delegation'
          ? request.deviceName + ' asks to send work here'
          : request.deviceName + ' is asking to connect'
      }
      closeLabel="Close access request"
      overlayClassName="responsive-sheet"
      onClose={onClose}
      dismissible={!busy}
      hideClose={busy}
      initialFocusRef={mode === 'here' ? input : undefined}
      initialFocusPolicy={mode === 'here' && !viewResult ? 'always' : 'panel'}
      footer={
        viewResult ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            {canDeny && (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  deny.mutate(requestId, {
                    onSuccess: onClose,
                    onError: (failure) => onFailure(failure, 'deny', false),
                  });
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
                disabled={busy}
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
          ariaLabel="Number mismatch"
        >
          <h2 tabIndex={-1} ref={heading}>
            That number didn’t match
          </h2>
          <p>The request from {request.deviceName} was turned down.</p>
          <p>
            If it’s your device, ask for access again on it. It will show a new
            number.
          </p>
        </PageCallout>
      ) : viewResult === 'stale' ? (
        <h2 tabIndex={-1} ref={heading}>
          That request has already been decided or has expired. Nothing was
          changed.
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
            />
          ) : (
            <p>{request.body}</p>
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
