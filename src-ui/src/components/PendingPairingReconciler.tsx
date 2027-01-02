import {
  completePendingPairing,
  completeVerifiedPairing,
  type PendingPairingExchange,
  useConnections,
} from '@kontourai/station-connect';
import { pairingStateCopy } from '@kontourai/station-contracts/pairing-copy';
import { useEffect, useRef } from 'react';
import { checkHostCompatibility } from '../lib/compatibilityLoader';

/**
 * The one durable completion owner for a submitted access request. It runs
 * whenever a request is pending, including while the connection manager is
 * open: an exchange that pauses for UI state leaves an approved request
 * unclaimed until the person happens to close a dialog.
 */
export default function PendingPairingReconciler({
  pending,
  onCompleted,
  onTerminalFailure,
  onConnectionWaiting,
  onApprovalWaiting,
  onIndeterminate,
}: {
  pending: PendingPairingExchange;
  onCompleted: () => void;
  onTerminalFailure: (
    title: string,
    message: string,
    reason?: 'match_mismatch',
  ) => void;
  onConnectionWaiting: () => void;
  onApprovalWaiting: () => void;
  onIndeterminate: (pending: PendingPairingExchange) => void;
}) {
  const {
    activeConnection,
    commitEndpointCandidate,
    commitVerifiedPairing,
    connections,
    markDeviceSession,
    reconcileHandshake,
    setActiveConnection,
    setCredential,
  } = useConnections();
  const indeterminateRef = useRef(onIndeterminate);
  indeterminateRef.current = onIndeterminate;
  const completedRef = useRef(onCompleted);
  const terminalFailureRef = useRef(onTerminalFailure);
  const connectionWaitingRef = useRef(onConnectionWaiting);
  const approvalWaitingRef = useRef(onApprovalWaiting);
  const connectionsRef = useRef(connections);
  const operationsRef = useRef({
    activeConnection,
    commitEndpointCandidate,
    commitVerifiedPairing,
    markDeviceSession,
    reconcileHandshake,
    setActiveConnection,
    setCredential,
  });
  completedRef.current = onCompleted;
  terminalFailureRef.current = onTerminalFailure;
  connectionWaitingRef.current = onConnectionWaiting;
  approvalWaitingRef.current = onApprovalWaiting;
  connectionsRef.current = connections;
  operationsRef.current = {
    activeConnection,
    commitEndpointCandidate,
    commitVerifiedPairing,
    markDeviceSession,
    reconcileHandshake,
    setActiveConnection,
    setCredential,
  };

  useEffect(() => {
    let disposed = false;
    let resumedAfterSharedAbort = false;
    const controller = new AbortController();
    const finish = (
      title: string,
      message: string,
      reason?: 'match_mismatch',
    ) => {
      if (disposed) return;
      if (reason) terminalFailureRef.current(title, message, reason);
      else terminalFailureRef.current(title, message);
    };
    const runCompletion = () => {
      void completePendingPairing(pending, {
        signal: controller.signal,
        isCurrent: () => {
          const target = connectionsRef.current.find(
            (connection) => connection.id === pending.targetConnectionId,
          );
          return (
            !disposed &&
            !!target &&
            (!pending.expectedEnvironmentId ||
              !target.environmentId ||
              target.environmentId === pending.expectedEnvironmentId)
          );
        },
        onProgress: ({ status }) => {
          if (disposed) return;
          if (status === 'waiting-for-connection') {
            connectionWaitingRef.current();
          } else {
            approvalWaitingRef.current();
          }
        },
        completePaired: async (result, { signal }) => {
          const failed = (title: string, message: string) => ({
            status: 'failed' as const,
            failure: { title, message },
          });
          try {
            const compatibility = await checkHostCompatibility(
              pending.endpoint,
              signal,
              // The bearer the approval just issued: a Station answers a page
              // on an address it only added to its list solely with it.
              result.credential,
            );
            if (signal.aborted) {
              return failed(
                'Station could not be saved',
                'Station stopped completing the approved request before this Station could be saved on this device.',
              );
            }
            if (compatibility.blocking) {
              return failed('Station update required', compatibility.reason);
            }
          } catch {
            return failed(
              'Station could not be verified',
              'Station compatibility could not be verified after approval. Request access again after checking reachability to this Station.',
            );
          }

          const target = connectionsRef.current.find(
            (connection) => connection.id === pending.targetConnectionId,
          );
          if (!target) {
            return failed(
              'Saved Station is no longer available',
              `The saved Station for this request was forgotten on this device. Add ${pending.targetConnectionLabel || 'the Station'} again, then request access.`,
            );
          }
          try {
            const operations = operationsRef.current;
            const connectionId = await completeVerifiedPairing(
              operations,
              {
                connectionId: target.id,
                name: target.name,
                endpoint: pending.endpoint,
                activate: pending.activateConnection,
                bindApprovedEndpoint: pending.activateConnection === false,
                preserveSelectedStation: pending.preserveSelectedStation,
              },
              { ...result, endpoint: pending.endpoint },
            );
            operations.reconcileHandshake(connectionId, {
              environmentId: result.environmentId,
              authentication: { scheme: 'bearer', protocolVersion: 1 },
            });
            return { status: 'completed' } as const;
          } catch (error) {
            if (
              error instanceof Error &&
              error.name === 'PairingControllerEndpointConflict'
            ) {
              return failed('Current Station route kept', error.message);
            }
            return failed(
              'Access was approved but not saved',
              'The Station approved this device, but the Station could not be saved on this device. Request access again after checking local storage.',
            );
          }
        },
      }).then((completion) => {
        if (disposed || completion.status === 'aborted') {
          if (
            !disposed &&
            completion.status === 'aborted' &&
            !controller.signal.aborted &&
            !resumedAfterSharedAbort
          ) {
            resumedAfterSharedAbort = true;
            runCompletion();
          }
          return;
        }
        if (completion.status === 'indeterminate') {
          indeterminateRef.current(completion.pending);
          return;
        }
        if (completion.status === 'not-started') {
          finish(
            'Couldn’t start connecting',
            'Local recovery storage is unavailable. Nothing was exchanged. Enable browser storage or use a supported Station app.',
          );
          return;
        }
        if (completion.status === 'paired') {
          completedRef.current();
          return;
        }
        if (completion.status === 'post-exchange-failed') {
          const failure = completion.failure;
          if (
            failure &&
            typeof failure === 'object' &&
            'title' in failure &&
            'message' in failure &&
            typeof failure.title === 'string' &&
            typeof failure.message === 'string'
          ) {
            finish(failure.title, failure.message);
          } else {
            finish(
              'Station could not be saved',
              'The Station approved this device, but it could not be saved on this device. Request access again.',
            );
          }
          return;
        }
        // The shared pairing-state map (archive#3849). This surface is chrome
        // that may be reporting on a Station the reader is not looking at, so
        // it takes the DEVICE-subject decline — archive#3387's distinction,
        // kept as a second named id rather than collapsed away — and names
        // that Station by its browser-local label.
        const stationLabel = pending.targetConnectionLabel;
        if (completion.status === 'declined') {
          const copy = pairingStateCopy(
            completion.reason === 'match_mismatch'
              ? 'mismatch-device'
              : 'declined-device',
            stationLabel,
          );
          finish(copy.title, copy.message, completion.reason);
          return;
        }
        if (completion.status === 'expired') {
          const copy = pairingStateCopy(
            pending.requestKind === 'direct'
              ? 'expired-access-request'
              : 'expired-pairing-code',
            stationLabel,
          );
          finish(copy.title, copy.message);
          return;
        }
        if (completion.status === 'unavailable') {
          const copy = pairingStateCopy(
            pending.requestKind === 'direct'
              ? 'unavailable-access-request'
              : 'unavailable-pairing-code',
            stationLabel,
          );
          finish(copy.title, copy.message);
          return;
        }
        if (completion.status === 'identity-changed') {
          finish(
            'Station identity changed',
            'The Station identity changed while this request was open. Request access again from the intended Station.',
          );
          return;
        }
        if (completion.status === 'failed') {
          finish(
            'Station could not be saved',
            'The Station returned an unexpected response while completing access. Request access again.',
          );
          return;
        }
      });
    };
    runCompletion();

    return () => {
      disposed = true;
      controller.abort();
    };
  }, [pending]);

  return null;
}
