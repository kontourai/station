import { useConnections } from '@kontourai/station-connect';
import { useSystemStatusForApiBaseQuery } from '@kontourai/station-sdk';
import { useEffect } from 'react';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  bannerStore,
} from '../../contexts/banner-store';
import { useWarningVisibility } from './hidden-warnings';

/** Publishes recovery facts from the existing host-scoped status query. */
export function HomeRecoveryBannerSource() {
  const { apiBase } = useConnections();
  const query = useSystemStatusForApiBaseQuery(apiBase);
  const recovery =
    query.isFetchedAfterMount && !query.isError
      ? query.data?.homeRecovery
      : undefined;
  const fact =
    recovery?.kind === 'recovered-from-copy' &&
    recovery.authorityTransferred === false
      ? {
          label: 'Station recovered from a copy',
          fingerprint: recovery.recoveryId,
        }
      : recovery?.kind === 'unavailable' && recovery.reason
        ? {
            label: 'Station recovery status unavailable',
            fingerprint: recovery.reason,
          }
        : recovery
          ? null
          : undefined;
  const { hidden, onHide } = useWarningVisibility(
    BANNER_IDS.homeRecovery,
    fact,
  );
  useEffect(() => {
    bannerStore.clear(BANNER_IDS.homeRecovery);
    if (hidden || !recovery || recovery.kind === 'not-restored') return;
    const actions = onHide
      ? [{ label: 'Hide until it changes', onClick: onHide }]
      : undefined;
    if (recovery.kind === 'unavailable') {
      bannerStore.present({
        id: BANNER_IDS.homeRecovery,
        priority: BANNER_PRIORITY.setup,
        tone: 'warning',
        badge: 'Recovery status',
        dismissible: false,
        actions,
        message: 'Couldn’t verify how this Station was restored.',
        detail: 'Check recent work before you continue.',
      });
    } else if (
      recovery.kind === 'recovered-from-copy' &&
      recovery.authorityTransferred === false &&
      typeof recovery.recoveryId === 'string' &&
      typeof recovery.snapshotCreatedAt === 'string' &&
      !Number.isNaN(Date.parse(recovery.snapshotCreatedAt))
    ) {
      bannerStore.present({
        id: BANNER_IDS.homeRecovery,
        occurrence: `${apiBase}:${recovery.recoveryId}`,
        priority: BANNER_PRIORITY.setup,
        tone: 'warning',
        badge: 'Recovered copy',
        dismissible: false,
        actions,
        message: `Recovered from a copy saved ${new Date(recovery.snapshotCreatedAt).toLocaleString()}.`,
        detail:
          'Work after this copy was saved may be missing. Check recent work before you continue.',
      });
    }
    return () => bannerStore.clear(BANNER_IDS.homeRecovery);
  }, [apiBase, hidden, onHide, recovery]);
  return null;
}
