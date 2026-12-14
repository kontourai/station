import { isLoopbackOrUnspecifiedHost } from '@kontourai/station-contracts/station-routes';

/** Match device pairing's self-address rule. LAN and VPN origins are eligible. */
export function isSharingOrigin(origin: string | undefined): origin is string {
  if (!origin || !URL.canParse(origin)) return false;
  const url = new URL(origin);
  return (
    url.origin === origin &&
    url.protocol === 'https:' &&
    !isLoopbackOrUnspecifiedHost(url.hostname)
  );
}
