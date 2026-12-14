import { isLoopbackOrUnspecifiedUrl } from '@kontourai/station-contracts/station-routes';

/** Shared by the answer warning and the sign-in address picker. */
export function isLoopbackOrigin(origin: string): boolean {
  return isLoopbackOrUnspecifiedUrl(origin);
}

/** Used only after the cross-device sharing check has failed. */
export function sharingAddressIssue(origin?: string): string {
  if (!origin) return 'Set up sharing';
  return isLoopbackOrigin(origin) ? 'This computer only' : 'HTTPS required';
}
