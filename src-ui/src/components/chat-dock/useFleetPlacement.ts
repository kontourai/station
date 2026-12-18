import type { FleetPlacementRequest } from '@kontourai/station-contracts/contribution';
import {
  checkFleetPlacement,
  type PeerCredentialSummary,
} from '@kontourai/station-sdk';
import { useEffect, useRef, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

type Scope = ReturnType<typeof useHostRequestAuthorityScope>;
type Intent = Omit<FleetPlacementRequest, 'destinations'>;

// The reviewed choice belongs to this sign-in and this exact task. Never
// redirect it when discovery, Project identity, or the saved connection changes.
export function useFleetPlacement(
  open: boolean,
  scope: Scope,
  intent: Intent | undefined,
  peer: PeerCredentialSummary | undefined,
) {
  const [pin, setPin] = useState<{
    input: FleetPlacementRequest;
    authority: string;
  }>();
  const [checking, setChecking] = useState(false);
  const [comparisonFailed, setComparisonFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const authority = JSON.stringify([scope?.apiBase, scope?.authorityKey]);
  const destination = pin?.input.destinations[0];
  const [reviewed, setReviewed] = useState<string>();
  const connection =
    peer &&
    JSON.stringify([
      authority,
      peer.environmentId,
      peer.updatedAt,
      peer.apiBase,
      peer.scope,
    ]);
  // Preserve the observed connection across missing inventory. A replacement
  // under the same environment id requires another explicit selection.
  useEffect(() => {
    if (!open) setReviewed(undefined);
    else if (connection && !reviewed) setReviewed(connection);
  }, [open, connection, reviewed]);
  const connectionChanged = Boolean(reviewed && reviewed !== connection);
  function reviewConnection() {
    setReviewed(undefined);
  }
  const pinInvalid =
    connectionChanged ||
    Boolean(
      pin &&
        (!intent ||
          !peer ||
          pin.authority !== authority ||
          destination?.environmentId !== peer.environmentId ||
          destination.updatedAt !== peer.updatedAt ||
          JSON.stringify({
            ...intent,
            destinations: pin.input.destinations,
          }) !== JSON.stringify(pin.input)),
    );
  const checkScope =
    open && scope && !pinInvalid
      ? JSON.stringify([authority, pin?.input])
      : undefined;
  useEffect(() => {
    setChecking(false);
    if (!open) {
      setPin(undefined);
      setComparisonFailed(false);
    }
    if (!checkScope) return;
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [open, checkScope]);

  function choose(input?: FleetPlacementRequest) {
    setPin(input ? { input, authority } : undefined);
    setComparisonFailed(false);
  }

  async function recheckDestination() {
    if (!pin || pinInvalid || !scope?.isCurrent() || pending.current)
      return false;
    const controller = new AbortController();
    pending.current = controller;
    setChecking(true);
    setComparisonFailed(false);
    try {
      const result = await checkFleetPlacement(
        scope,
        pin.input,
        controller.signal,
      );
      if (controller.signal.aborted || !scope.isCurrent()) return false;
      const accepted = result.recommendedId === destination?.environmentId;
      setComparisonFailed(!accepted);
      return accepted;
    } catch {
      if (!controller.signal.aborted) setComparisonFailed(true);
      return false;
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setChecking(false);
      }
    }
  }
  return {
    pin,
    checking,
    authority,
    pinInvalid,
    comparisonFailed,
    choose,
    reviewConnection,
    recheckDestination,
  };
}
