import { useCallback } from 'react';
import type { SavedConnection } from '../core/types';
import { useConnections } from './ConnectionsContext';
import type { PairingResult } from './DevicePairingPanel';
import {
  completeVerifiedPairing,
  type PairedDeviceSummary,
} from './pairingCompletion';

/**
 * What a typed-code or scanned pairing does when it succeeds, for a page that
 * is not the Stations dialog (the connect screen draws its code form inline):
 * save the verified Station, hold the credential and make it the active one.
 * The dialog uses the same function, so the two cannot drift apart.
 *
 * `passesCompatibility` answers whether this build may talk to the Station at
 * that address, and says why not on its own screen when it may not. It is given
 * the bearer the exchange just issued, so a Station that isn't updated yet and
 * answers a page on an added address only when it carries one can be asked. The
 * result is the saved connection, or null when the Station was refused.
 */
export function usePairedDeviceCompletion({
  passesCompatibility,
  onPairingSucceeded,
}: {
  passesCompatibility: (
    endpoint: string,
    credential?: string,
  ) => Promise<boolean>;
  onPairingSucceeded?: (paired: PairedDeviceSummary) => void;
}): (result: PairingResult) => Promise<SavedConnection | null> {
  const {
    addConnection,
    commitVerifiedPairing,
    markDeviceSession,
    reconcileHandshake,
    setActiveConnection,
    setCredential,
  } = useConnections();
  return useCallback(
    async (result) => {
      // The pairing exchange itself is untouched: this only decides whether
      // the resulting Station is worth saving.
      if (!(await passesCompatibility(result.endpoint, result.credential)))
        return null;
      const candidate = addConnection('Paired Station', result.endpoint);
      const connectionId = await completeVerifiedPairing(
        {
          commitVerifiedPairing,
          setActiveConnection,
          setCredential,
          markDeviceSession,
          onPairingSucceeded,
        },
        {
          connectionId: candidate.id,
          name: candidate.name,
          endpoint: result.endpoint,
        },
        result,
      );
      return (
        reconcileHandshake(connectionId, {
          environmentId: result.environmentId,
          authentication: { scheme: 'bearer', protocolVersion: 1 },
        }) ?? candidate
      );
    },
    [
      addConnection,
      commitVerifiedPairing,
      markDeviceSession,
      onPairingSucceeded,
      passesCompatibility,
      reconcileHandshake,
      setActiveConnection,
      setCredential,
    ],
  );
}
