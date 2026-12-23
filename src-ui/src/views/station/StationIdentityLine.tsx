import { useConnections } from '@kontourai/station-connect';
import {
  useConfigProvenanceQuery,
  useConfigQuery,
  useSystemStatusForApiBaseQuery,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { useStationConditions } from '../../components/notifications/StationConditions';
import { openStationDetails } from '../../components/notifications/stationDetailsEvents';
import { StatusChip } from '../../components/StatusChip';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { reachPhrase } from '../../lib/stationReach';
import { isManagedLock } from '../settings/SettingRowStatus';

/**
 * The line under the Station page's title: whether the Station answered, how
 * it is reached, Rename, and Review Station while the Station has notices. It is the page header's subtitle, so it sits
 * where every other page's subtitle does; the Rename editor it opens is in the
 * page body.
 */
export function StationIdentityLine({
  renaming,
  onRename,
}: {
  renaming: boolean;
  onRename: () => void;
}) {
  const { activeConnection } = useConnections();
  const { apiBase } = useApiBase();
  const status = useSystemStatusForApiBaseQuery(apiBase);
  // Rename needs a saved name and an operator's write; a device that cannot
  // read the Station's settings has no Rename to offer. Under a managed lock
  // the editor would be wholly disabled, so Rename is not offered; Settings ›
  // System says who sets the name.
  const configRead = useConfigQuery().isSuccess;
  // Offered only once the lock question is answered, so Rename never shows
  // for a moment and then goes.
  const provenance = useConfigProvenanceQuery(undefined, {
    refetchOnMount: true,
  });
  const canRename =
    configRead &&
    provenance.isSuccess &&
    !isManagedLock(provenance.data?.stationName);
  // Every notice the header chip counts opens in the Station details dialog;
  // this is the way in from the page, whatever the notice.
  const hasNotices = useStationConditions().length > 0;
  if (!status.isSuccess && !status.isError) {
    return (
      <StatusChip tone="neutral">
        {activeConnection ? 'Checking connection' : 'No Station connected'}
      </StatusChip>
    );
  }
  const reach = reachPhrase(activeConnection);
  return (
    <span className="station-identity__line">
      <StatusChip tone={status.isError ? 'negative' : 'positive'}>
        {status.isError ? 'Can’t connect' : 'Connected'}
      </StatusChip>{' '}
      {status.isSuccess && reach && (
        <span className="station-identity__reach">
          The Station you are using now. Reached {reach}.
        </span>
      )}{' '}
      {canRename && !renaming ? (
        <Button variant="ghost" tone="link" onClick={onRename}>
          Rename
        </Button>
      ) : null}{' '}
      {hasNotices ? (
        <Button variant="ghost" tone="link" onClick={openStationDetails}>
          Review Station
        </Button>
      ) : null}
    </span>
  );
}
