import {
  type SavedConnection,
  useConnections,
} from '@kontourai/station-connect';
import type { DevicePresentation } from '@kontourai/station-contracts/system-status';
import { notifyManager, QueryClientContext } from '@tanstack/react-query';
import { useCallback, useContext, useSyncExternalStore } from 'react';
import { useBundledServerStatus } from '../platform/useBundledServerStatus';

/**
 * The name `@kontourai/station-connect` gives the connection it seeds for
 * the Station that served this page (`makeDefaultStore`). The store finds
 * that connection by this name, so the stored name is never rewritten.
 */
export const SEEDED_STATION_CONNECTION_NAME = 'Default';

/**
 * #4402: the name a saved Station is shown by. The seeded "Default"
 * connection reads as the Station's own name (`devicePresentation.stationName`:
 * the name its operator saved, else the computer's name), because "via
 * Default" reads like a setting value. A name the person gave a Station on
 * this device is shown as given.
 */
export function stationDisplayName(
  savedName: string | null | undefined,
  hostName: string | null | undefined,
  stationName?: string | null,
): string | undefined {
  const name = savedName?.trim();
  if (!name) return undefined;
  // `resolveHostName` answers "the host" when the machine reports no name.
  const machine = stationName?.trim() || hostName?.trim();
  return name === SEEDED_STATION_CONNECTION_NAME &&
    machine &&
    machine !== 'the host'
    ? machine
    : name;
}

/** The parts of `/api/system/status` the Station's name and details read. */
export interface CachedStationStatus {
  devicePresentation?: DevicePresentation;
  build?: { shortSha?: string; channel?: string };
}

/**
 * The `/api/system/status` answer already cached for the active Station
 * (`useSystemStatusForApiBaseQuery`'s key). Read only: this starts no request
 * of its own, and outside a query client it is simply unknown.
 */
export function useCachedStationStatus(): CachedStationStatus | undefined {
  const { apiBase } = useConnections();
  const client = useContext(QueryClientContext);
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!client) return () => {};
      // Query observers can be created during a sibling's render. Subscribe
      // only to cache changes and deliver them on React Query's schedule.
      const onChange = notifyManager.batchCalls(notify);
      return client.getQueryCache().subscribe((event) => {
        if (
          event.query.queryKey[0] === 'system-status' &&
          (event.type === 'added' ||
            event.type === 'updated' ||
            event.type === 'removed')
        )
          onChange();
      });
    },
    [client],
  );
  // `useSystemStatusForApiBaseQuery` keys by base; `useSystemStatusQuery`
  // reads the active Station under the bare key.
  const read = () =>
    client?.getQueryData<CachedStationStatus>(['system-status', apiBase]) ??
    client?.getQueryData<CachedStationStatus>(['system-status']);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The name the Station reports for itself (its operator's, else its
 * computer's): the one name every device sees. `undefined` until it answers.
 */
function reportedStationName(
  status: CachedStationStatus | undefined,
): string | undefined {
  const presentation = status?.devicePresentation;
  const name =
    presentation?.stationName?.trim() || presentation?.hostName?.trim();
  // `resolveHostName` answers "the host" when the machine reports no name.
  return name && name !== 'the host' ? name : undefined;
}

/**
 * What THIS device calls the active saved Station: the label it saved, with
 * the seeded "Default" and a generated local name read as the Station's own.
 * It is a browser-local label, and it stays on the browser-local entry.
 */
function useActiveSavedLabel(): string | undefined {
  const { activeConnection } = useConnections();
  const status = useCachedStationStatus();
  const generatedLocalName =
    activeConnection?.name !== undefined &&
    /^local(?:-[0-9]+|-bundled)?$/i.test(activeConnection.name);
  const bundled = useBundledServerStatus(
    generatedLocalName && !!activeConnection?.ownerId,
  );
  if (
    activeConnection?.ownerId &&
    bundled?.ownership === 'sidecar' &&
    bundled.instanceId === activeConnection.ownerId &&
    generatedLocalName
  )
    return 'This computer';
  return stationDisplayName(
    activeConnection?.name,
    status?.devicePresentation?.hostName,
    status?.devicePresentation?.stationName,
  );
}

/**
 * The name of the Station this device is using now: the name that Station
 * reports for itself, whether it is a remote one, this computer's own or the
 * origin a browser was served from. A label this browser saved for the entry
 * never replaces it; the label is only what the entry reads until the Station
 * has answered, and what every other saved entry is called.
 */
export function useActiveStationName(): string | undefined {
  const reported = reportedStationName(useCachedStationStatus());
  const saved = useActiveSavedLabel();
  return reported ?? saved;
}

/**
 * The name the active Station's operator gave it, else its computer's name:
 * what the Station page titles itself and what Rename starts from. It never
 * falls back to this device's own label for the saved entry, so it is the
 * name every device sees or nothing.
 */
export function useThisStationName(): string | undefined {
  const presentation = useCachedStationStatus()?.devicePresentation;
  return presentation?.stationName?.trim() || presentation?.hostName?.trim();
}

/**
 * The name the Stations lists show for a saved Station: this device's own
 * label for each entry. Only the seeded "Default" (or a generated local name)
 * of the active entry reads as the Station's own name, so the chip, the
 * Station page and the manager say one name; a name this browser gave an
 * entry stays that entry's label.
 */
export function useConnectionLabel(): (
  connection: SavedConnection,
) => string | undefined {
  const { activeConnection } = useConnections();
  const activeName = useActiveSavedLabel();
  const activeId = activeConnection?.id;
  return useCallback(
    (connection: SavedConnection) =>
      connection.id === activeId ? activeName : undefined,
    [activeId, activeName],
  );
}
