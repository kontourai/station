import {
  type ApiRequestScope,
  authenticatedFetch,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { consentReviewUrl } from '../../utils/consentReviewUrl';

/**
 * A refusal this module words itself (a confirmation that was denied,
 * expired or came from the wrong host): its message is for the person and is
 * shown as written. Anything else is described by `describeStationFailure`.
 */
export class DeviceAdminError extends Error {
  constructor(
    message: string,
    /**
     * Station couldn't say how the change ended: it may still be applied (a
     * confirmation left pending, a status that couldn't be read or isn't
     * known). False where nothing was applied.
     */
    readonly outcomeUnknown = false,
  ) {
    super(message);
  }
}

/** The confirmation outcomes after which nothing was applied, for sure. */
const NOTHING_APPLIED = new Set([
  'denied',
  'target_changed',
  'session_ended',
  'expired',
]);

/** A passkey check the Station is waiting on, for the "Confirm it's you" step. */
export interface StepUpReview {
  /** The Station's own confirmation page; the person opens it to confirm. */
  reviewUrl: string;
  close: () => void;
}

const POLL_MS = 1_500;

function stepUpOutcomeMessage(status: string): string {
  switch (status) {
    case 'denied':
      return 'Cancelled. Nothing was applied.';
    case 'target_changed':
      return 'This changed since you asked. Nothing was applied; try again.';
    case 'session_ended':
      return 'Your operator session ended; sign in again. Nothing was applied.';
    case 'expired':
      return 'The confirmation expired. Nothing was applied.';
    default:
      return 'Check the confirmation page before trying again.';
  }
}

export function useDeviceReview() {
  const [review, setReview] = useState<StepUpReview | null>(null);

  const confirmWithPasskey = useCallback(
    async (
      scope: ApiRequestScope & { isCurrent(): boolean },
      { id, reviewUrl }: { id: string; reviewUrl: string },
    ) => {
      assertCurrent(scope);
      const { apiBase, authorityKey } = scope;
      const requestScope = { apiBase, authorityKey };
      // The confirmation page must be the Station's own HTTPS consent origin,
      // never another host: this link is where a passkey is presented.
      const reviewHref = consentReviewUrl(apiBase, reviewUrl);
      if (!reviewHref)
        throw new DeviceAdminError(
          'The Station sent an invalid confirmation address.',
        );
      // Only the consent page can cancel. Check for a decision even if the
      // person closes this dialog between approval and the next poll.
      let closed = false;
      const confirmation = {
        reviewUrl: reviewHref,
        close() {
          closed = true;
          setReview(null);
        },
      };
      setReview(confirmation);
      try {
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
          assertCurrent(scope);
          const finalCheck = closed;
          const poll = await authenticatedFetch(
            `${apiBase}/api/pairing/device-access-transactions/${encodeURIComponent(id)}`,
            {
              requestScope,
              credentials: 'include',
              headers: { 'X-Station-Background-Refresh': '1' },
            },
          );
          if (!poll.ok)
            throw new DeviceAdminError(
              'The confirmation status is unavailable. Check device access before trying again.',
              true,
            );
          const transaction: { status?: string; effect?: unknown } =
            await poll.json();
          assertCurrent(scope);
          if (transaction.status === 'approved')
            return new Response(JSON.stringify(transaction.effect ?? {}), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          if (transaction.status !== 'pending')
            throw new DeviceAdminError(
              stepUpOutcomeMessage(transaction.status ?? ''),
              !NOTHING_APPLIED.has(transaction.status ?? ''),
            );
          if (finalCheck)
            throw new DeviceAdminError(
              'Confirmation was still pending when you closed the dialog. Check the passkey page before trying again.',
              true,
            );
        }
      } finally {
        setReview((current) => (current === confirmation ? null : current));
      }
    },
    [],
  );
  return { review, confirmWithPasskey };
}

function assertCurrent(scope: { isCurrent(): boolean }) {
  if (!scope.isCurrent())
    throw new DeviceAdminError('Your sign-in changed. Review access again.');
}

/**
 * Device access changes (rename, change access, remove) through the Station's
 * own routes. The routes decide who may: the operator, or a paired device
 * with device administration, and an operator session also needs a passkey
 * confirmation. When the Station answers 202 `step_up_required` this opens no
 * window itself: it hands back the confirmation address for the page to
 * offer ("Confirm it's you"), then waits for the Station to say approved. A
 * denied, expired or changed request applies nothing.
 */
export function useDeviceAdmin(
  scope: ApiRequestScope & { isCurrent(): boolean },
) {
  const { apiBase } = scope;
  const queryClient = useQueryClient();
  const { review, confirmWithPasskey } = useDeviceReview();

  const request = useCallback(
    async (path: string, init: RequestInit = {}): Promise<Response> => {
      const requestScope = { apiBase, authorityKey: scope.authorityKey };
      assertCurrent(scope);
      const response = await authenticatedFetch(`${apiBase}${path}`, {
        ...init,
        requestScope,
        credentials: 'include',
      });
      if (response.status !== 202) return response;
      const body: {
        status?: string;
        transaction?: { id?: unknown; reviewUrl?: unknown };
      } = await response.json();
      const id = body.transaction?.id;
      const reviewUrl = body.transaction?.reviewUrl;
      if (
        body.status !== 'step_up_required' ||
        typeof id !== 'string' ||
        typeof reviewUrl !== 'string'
      )
        throw new DeviceAdminError(
          'The Station sent an invalid confirmation request.',
        );
      return confirmWithPasskey(scope, { id, reviewUrl });
    },
    [apiBase, scope, confirmWithPasskey],
  );

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['paired-devices'] }),
    [queryClient],
  );
  return { request, review, refresh };
}
