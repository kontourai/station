import { readStationHomeRecovery } from '@kontourai/station-shared/station-home-archive';

/**
 * The recovery id of a restored Station home, or undefined for one that was
 * never restored (or whose record cannot be read: the stream then keeps its
 * stored identity rather than failing a connection). A supported restore
 * copies an older event store back into the home and publishes a new id; the
 * event stream epoch incorporates it (`EventStore.eventStreamEpoch`).
 */
export function stationHomeRecoveryId(home: string): () => string | undefined {
  return () => {
    const recovery = readStationHomeRecovery(home);
    return recovery.kind === 'recovered'
      ? recovery.recovery.recoveryId
      : undefined;
  };
}
