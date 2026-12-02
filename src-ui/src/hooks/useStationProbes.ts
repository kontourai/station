import type { SavedConnection } from '@kontourai/station-connect';
import { useEffect, useState } from 'react';
import {
  isProbeable,
  probeStation,
  type StationProbe,
} from '../lib/stationSwitcher';

const CHECK_INTERVAL_MS = 15_000;

/** The inactive addresses visible in the Station switcher or Updates. */
export function useStationProbes(
  connections: readonly SavedConnection[],
  activeId: string | undefined,
) {
  const [probes, setProbes] = useState<
    Record<string, { address: string; probe: StationProbe }>
  >({});
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let live = true;
    const check = () => {
      setNow(Date.now());
      for (const connection of connections) {
        if (connection.id === activeId || !isProbeable(connection)) continue;
        const address = connection.url;
        void probeStation(address).then((probe) => {
          if (!live) return;
          setProbes((current) => ({
            ...current,
            [connection.id]: { address, probe },
          }));
          setNow(Date.now());
        });
      }
    };
    check();
    const timer = window.setInterval(check, CHECK_INTERVAL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [connections, activeId]);
  const probeFor = (connection: SavedConnection): StationProbe | undefined => {
    const result = probes[connection.id];
    if (result?.address === connection.url && isProbeable(connection))
      return result.probe;
  };
  return { probeFor, now };
}
