import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  authenticatedFetch,
  getJson,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import { useRetainedReadFailure } from '../state';

// Loaded on demand so Project and Task pages do not list the routes contract
// among their dependencies before Home paints.
const routesContract = () =>
  import('@kontourai/station-contracts/station-routes');

export interface InvitationRoutes {
  failure: ReturnType<typeof useRetainedReadFailure>;
  retry: () => void;
  origins: string[];
  confirm: (origin: string) => Promise<boolean>;
}

/** The host returns only configured account origins admitted for this Station. */
export function useInvitationRoutes(
  authority: ApiRequestScope | undefined,
  stationId: string | undefined,
  defaultOrigin: string | undefined,
): InvitationRoutes | undefined {
  const previews = useFeaturePreviewsQuery(
    authority?.apiBase,
    { enabled: !!authority && !!defaultOrigin },
    authority,
  );
  const enabled =
    !!authority &&
    !!stationId &&
    defaultOrigin?.startsWith('https://') === true &&
    previews.isSuccess &&
    Array.isArray(previews.data) &&
    previews.data.some(
      (item) =>
        item.id === 'dynamic-route-publications' && item.enabled === true,
    );
  const routes = useQuery({
    queryKey: [
      'invitation-routes',
      authority?.apiBase,
      authority?.authorityKey,
      stationId,
      defaultOrigin,
    ],
    enabled,
    queryFn: async ({ signal }) => {
      if (!enabled || !authority) return [];
      const {
        isSharingOrigin,
        parseStationRoutesResponse,
        STATION_ROUTES_PATH,
      } = await routesContract();
      signal.throwIfAborted();
      const response = await getJson(
        `${authority.apiBase}${STATION_ROUTES_PATH}?purpose=invitation`,
        { signal, requestScope: authority, maxResponseBytes: 64 * 1024 },
      );
      if ([401, 403, 404].includes(response.status)) return [];
      if (!response.ok) throw new StationHttpError(response.status);
      const data = await response.json();
      const report = parseStationRoutesResponse(data);
      if (
        report?.environmentId !== stationId ||
        data.invitation?.defaultOrigin !== defaultOrigin ||
        !Array.isArray(data.invitation.passwordOrigins)
      )
        return [];
      return [...new Set<string>(data.invitation.passwordOrigins)].filter(
        (origin) => origin !== defaultOrigin && isSharingOrigin(origin),
      );
    },
    // Cancellation must never count as a fresh read of the allowlist.
    structuralSharing: false,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
  });

  const failure = useRetainedReadFailure(routes, { held: true });
  const current = useRef<string[]>([]);
  useLayoutEffect(() => {
    current.current = enabled && routes.isSuccess ? routes.data : [];
    return () => {
      current.current = [];
    };
  }, [enabled, routes.data, routes.isSuccess]);

  async function verifyRoute(origin: string) {
    // Never send a token or Station credential to the candidate. The host checks
    // the public handshake, guest page and password provider. An absent check cannot approve an alternate route.
    if (
      !authority ||
      !enabled ||
      routes.isFetching ||
      !routes.data?.includes(origin)
    )
      return false;
    const fresh = await routes.refetch({ throwOnError: true });
    if (
      !fresh.isSuccess ||
      fresh.data === routes.data ||
      !fresh.data.includes(origin)
    )
      return false;
    const { parseStationEndpointCheck, STATION_ENDPOINT_CHECK_PATH } =
      await routesContract();
    const response = await authenticatedFetch(
      `${authority.apiBase}${STATION_ENDPOINT_CHECK_PATH}`,
      {
        method: 'POST',
        requestScope: authority,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: origin, purpose: 'invitation' }),
      },
    );
    if (!response.ok) return false;
    const answer = await response.json();
    if (answer?.purpose !== 'invitation') return false;
    const checked = parseStationEndpointCheck(answer);
    return (
      current.current.includes(origin) &&
      checked?.endpoint === origin &&
      checked.result === 'same-station'
    );
  }
  if (!enabled) return undefined;
  return {
    failure,
    retry: () => void routes.refetch({ cancelRefetch: false }),
    origins: routes.isSuccess ? routes.data : [],
    confirm: verifyRoute,
  };
}
