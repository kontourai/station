/**
 * What a connect screen does with a pairing code typed into its own card
 * (#6048): check that this build may talk to the Station, save it, and hold
 * the result so the screen can say what this device may now do there.
 *
 * The browser connect screen (`GuidedConnect`) and the phone welcome
 * (`MobileWelcomeBoundary`) both draw the code card inline, so they share
 * this rather than each keeping a copy of the compatibility wording.
 */

import {
  type PairedDeviceSummary,
  type PairingResult,
  usePairedDeviceCompletion,
} from '@kontourai/station-connect';
import { useCallback, useState } from 'react';
import { checkHostCompatibility } from '../lib/compatibilityLoader';
import { triggerHaptic } from '../platform/native/haptics';

export const INCOMPATIBLE_STATION_COPY =
  'This Station and this app can’t work together until one of them is updated.';
export const UNVERIFIED_COMPATIBILITY_COPY =
  'Station compatibility could not be verified. Check that this device can reach the Station, then try again.';

export function useCodePairing({
  onSucceeded,
}: {
  /** Runs once a pairing has saved a usable Station, before it is shown. */
  onSucceeded?: (paired: PairedDeviceSummary) => void;
} = {}) {
  const [pairingError, setPairingError] = useState<string>();
  const [paired, setPaired] = useState<PairedDeviceSummary | null>(null);
  const succeeded = useCallback(
    (summary: PairedDeviceSummary) => {
      triggerHaptic('success');
      onSucceeded?.(summary);
      setPaired(summary);
    },
    [onSucceeded],
  );
  const passesCompatibility = useCallback(
    async (endpoint: string, credential?: string) => {
      try {
        const result = await checkHostCompatibility(
          endpoint,
          undefined,
          credential,
        );
        if (!result.blocking && result.verdict === 'compatible') return true;
        setPairingError(
          result.verdict === 'unknown'
            ? result.reason
            : INCOMPATIBLE_STATION_COPY,
        );
      } catch {
        setPairingError(UNVERIFIED_COMPATIBILITY_COPY);
      }
      return false;
    },
    [],
  );
  const completePairing = usePairedDeviceCompletion({
    passesCompatibility,
    onPairingSucceeded: succeeded,
  });
  const handlePaired = useCallback(
    async (result: PairingResult) => {
      setPairingError(undefined);
      await completePairing(result);
    },
    [completePairing],
  );
  const dismissPaired = useCallback(() => setPaired(null), []);
  return {
    paired,
    pairingError,
    setPairingError,
    succeeded,
    handlePaired,
    dismissPaired,
  };
}
