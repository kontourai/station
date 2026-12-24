import {
  describeDeviceGrant,
  describeDeviceScope,
  describeRequestedPowers,
  requestedScopeTokens,
} from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { DevicePairingAttentionItem } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import {
  DEVICE_REQUESTABLE_EXTRA_SCOPES,
  PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
  PAIRING_SCOPE_CODING_EXEC,
  PAIRING_SCOPE_DESCRIPTIONS,
  type PairingScope,
  unchosenApprovalScope,
} from '@kontourai/station-contracts/environment-security';
import { pairingApprovalCopy } from '@kontourai/station-contracts/pairing-copy';
import {
  DevicePairingRequestActionError,
  useAttentionQuery,
  useDenyDevicePairingRequestMutation,
} from '@kontourai/station-sdk';
import { useEffect, useRef, useState } from 'react';
import { AccessRequestReview } from '../../components/attention/AccessRequestReview';
import { Button } from '../../components/Button';
import { useApiBase } from '../../contexts/ApiBaseContext';
import {
  publishInboxDecision,
  useRecordInboxDecision,
} from '../../hooks/useRecordInboxDecision';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { describeStationFailure } from '../../utils/stationFailure';
import { usePendingDeviceRequests } from './useStationData';

/** Why a decision did not go through, in the words the approver can act on. */
function decisionError(error: unknown, action: 'approve' | 'deny'): string {
  if (error instanceof DevicePairingRequestActionError) {
    if (error.status === 401)
      return 'This device’s access to this Station needs review. Reconnect it, then try again.';
    if (error.status === 403)
      return action === 'approve'
        ? 'This device can’t approve access requests. Approve it from the Station’s own computer, or ask the operator.'
        : 'This device can’t turn down access requests. Do it on the Station’s own computer, or ask the operator.';
    if (error.status === 404 || error.status === 410)
      return 'That request has already expired or been removed.';
  }
  return describeStationFailure(error).body;
}

/**
 * What a request asks for, by name. A preset reads as itself ("Read-only");
 * anything else lists each permission, so "Custom access" never stands in for
 * what Approve would grant.
 */
function askedFor(scope: string): string {
  const tokens = requestedScopeTokens(scope);
  const isExtra = (token: PairingScope) =>
    (DEVICE_REQUESTABLE_EXTRA_SCOPES as readonly PairingScope[]).includes(
      token,
    );
  const extras = tokens.filter(isExtra);
  const base = tokens.filter((token) => !isExtra(token));
  const preset = base.length ? describeDeviceScope(base.join(' ')) : undefined;
  const grant = describeDeviceGrant(base);
  const named =
    preset && preset !== 'Custom access'
      ? preset
      : grant.charAt(0).toUpperCase() + grant.slice(1);
  if (extras.length === 0) return named || describeDeviceScope(scope);
  const elevated = extras.map(
    (token) =>
      ELEVATED_PHRASES[token] ??
      PAIRING_SCOPE_DESCRIPTIONS[token].label.toLowerCase(),
  );
  return `${named ? `${named} plus ` : ''}${elevated.join(' and ')}`;
}

/** The elevated permissions a request may carry, in the words a person weighs. */
const ELEVATED_PHRASES: Partial<Record<PairingScope, string>> = {
  [PAIRING_SCOPE_CODING_EXEC]: 'command execution',
  [PAIRING_SCOPE_APPROVAL_FULL_ACCESS]: 'skipping approval prompts',
};

/**
 * Devices asking for access, at the top of the page. It is the existing
 * pairing approval: Approve and Deny go to the same routes, and the Station's
 * own checks decide who may. Only a viewer the Station says can decide is
 * shown a request (the Station withholds the rest, and so does this list), and
 * what a device asks for is shown before Approve. A Station that wants a
 * passkey first answers with its confirmation page, which "Confirm with
 * passkey" opens; a request that needs a person's account linked opens the full
 * review in the connect dialog.
 */
export function PendingAccessRequests({
  focusRequest,
}: {
  focusRequest?: string | null;
} = {}) {
  const { apiBase } = useApiBase();
  const requests = usePendingDeviceRequests().filter(
    (request) => request.viewerCanDecide,
  );
  const deny = useDenyDevicePairingRequestMutation(apiBase);
  const recordDecision = useRecordInboxDecision();
  const attention = useAttentionQuery(apiBase);
  const busy = deny.isPending;
  const [reviewing, setReviewing] = useState<{
    request: DevicePairingAttentionItem;
    apiBase: string;
  } | null>(null);
  const openedFocus = useRef<string | null>(null);
  const reviewKey = reviewing && requestInstanceKey(reviewing.request);
  const liveReview = requests.find(
    (request) => requestInstanceKey(request) === reviewKey,
  );
  const focusedRow = requests.find(
    (request) => request.source.requestId === focusRequest,
  );
  useEffect(() => {
    if (reviewing && reviewing.apiBase !== apiBase) setReviewing(null);
  }, [apiBase, reviewing]);
  useEffect(() => {
    if (!focusRequest) {
      openedFocus.current = null;
      return;
    }
    const key = apiBase + ':' + focusRequest;
    if (openedFocus.current === key || !focusedRow) return;
    openedFocus.current = key;
    document
      .getElementById('access-request-' + focusRequest)
      ?.scrollIntoView?.({ block: 'nearest' });
    if (focusedRow.requiresAccountBinding)
      openConnectionsModal({ mode: 'pair-host', focusRequestId: focusRequest });
    else setReviewing({ request: focusedRow, apiBase });
  }, [apiBase, focusRequest, focusedRow]);

  if (!requests.length && !focusRequest && !reviewing) return null;
  return (
    <>
      {focusRequest &&
      attention.isSuccess &&
      !focusedRow &&
      openedFocus.current !== apiBase + ':' + focusRequest ? (
        <p role="status">{pairingApprovalCopy.decided}</p>
      ) : null}
      <ul className="station-requests" aria-label="Devices asking for access">
        {requests.map((request) => {
          const requestId = request.source.requestId;
          const denyError =
            deny.isError && deny.variables === requestId
              ? decisionError(deny.error, 'deny')
              : null;
          // Each action only where its call would go through. A Station that
          // does not say reads as one answer for both.
          const canApprove =
            request.viewerCanApprove ?? request.viewerCanDecide;
          const canDeny = request.viewerCanDeny ?? request.viewerCanDecide;
          const delegation = request.requestKind === 'delegation';
          // What Approve would grant. A delegation's scope arrives in its own
          // field (an older client never sees it as boxes to untick), and the
          // preset says what it lets the other Station do, not just its name.
          const requestedScope =
            request.requestedScope ?? request.delegationScope;
          const asked = !requestedScope
            ? null
            : describeDeviceScope(requestedScope) === 'Delegation'
              ? 'It could view this Station and start, continue and steer its chats and Agent work.'
              : (describeRequestedPowers(
                  requestedScope,
                  request.unchosenScope ??
                    unchosenApprovalScope({ scope: requestedScope }),
                  {
                    managesDevices: request.managesDevices,
                    subject: 'If you approve, it',
                  },
                ) ?? `Asks for ${askedFor(requestedScope)}.`);
          return (
            <li
              key={requestId}
              id={'access-request-' + requestId}
              className="station-request"
            >
              <div className="station-request__text">
                <strong className="station-request__title">
                  {delegation
                    ? `${request.deviceName} asks to send work here`
                    : `${request.deviceName} asks for access`}
                </strong>
                {asked ? (
                  <span className="station-request__detail">
                    {asked}{' '}
                    {canApprove
                      ? 'You’ll type the number its screen shows.'
                      : null}
                  </span>
                ) : canApprove ? (
                  <span className="station-request__detail">
                    You’ll type the number its screen shows.
                  </span>
                ) : null}
                {!canApprove ? (
                  <span className="station-request__detail">
                    {delegation
                      ? `${currentDeviceNoun().sentenceStart} can’t approve another Station. Approve it from the Station’s own computer, or ask the operator.`
                      : `${currentDeviceNoun().sentenceStart} can’t grant that access. Approve it from the Station’s own computer, or ask the operator.`}
                  </span>
                ) : null}
                {denyError ? (
                  <span role="alert" className="station-request__error">
                    {denyError}
                  </span>
                ) : null}
              </div>
              <div className="station-request__actions">
                {canDeny ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      const record = recordDecision(
                        requestInstanceKey(request),
                        'Denied.',
                      );
                      publishInboxDecision(deny.mutateAsync(requestId), record);
                    }}
                  >
                    {delegation || request.requiresAccountBinding
                      ? 'Deny'
                      : 'Not mine'}
                  </Button>
                ) : null}
                {canApprove ? (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onClick={() => {
                      deny.reset();
                      if (request.requiresAccountBinding)
                        openConnectionsModal({
                          mode: 'pair-host',
                          focusRequestId: requestId,
                        });
                      else setReviewing({ request, apiBase });
                    }}
                  >
                    Review
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {reviewing && reviewing.apiBase === apiBase ? (
        <AccessRequestReview
          key={JSON.stringify([apiBase, reviewKey])}
          request={liveReview ?? reviewing.request}
          pendingCount={requests.length}
          requestIsPending={liveReview !== undefined}
          onClose={() => setReviewing(null)}
        />
      ) : null}
    </>
  );
}
