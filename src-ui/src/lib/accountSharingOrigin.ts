import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  isLoopbackOrUnspecifiedUrl,
  isSharingOrigin,
} from '@kontourai/station-contracts/station-routes';

/** Only expose an eligible destination to link creation and copy controls. */
export function guestOrigin(value?: string): string | undefined {
  return isSharingOrigin(value) ? value : undefined;
}

/** Shared by the answer warning and the sign-in address picker. */
export function isLoopbackOrigin(origin: string): boolean {
  return isLoopbackOrUnspecifiedUrl(origin);
}

/** Used only after the cross-device sharing check has failed. */
export function sharingAddressIssue(origin?: string): string {
  if (!origin) return 'Set up sharing';
  return isLoopbackOrigin(origin)
    ? `${currentDeviceNoun().stationComputerStart} only`
    : 'HTTPS required';
}
