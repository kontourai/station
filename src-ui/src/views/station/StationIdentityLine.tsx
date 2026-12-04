import { useConnections } from '@kontourai/station-connect';
import {
  useConfigQuery,
  useSystemStatusForApiBaseQuery,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { StatusPill } from '../../components/StatusPill';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { reachPhrase } from '../../lib/stationReach';

/**
 * The line under the Station page's title: whether the Station answered, how
 * it is reached, and Rename. It is the page header's subtitle, so it sits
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
  // read the Station's settings has no Rename to offer.
  const canRename = useConfigQuery().isSuccess;
  return (
    <span className="station-identity__line">
      <StatusPill tone={status.isError ? 'negative' : 'positive'}>
        {status.isError ? 'Can’t connect' : 'Connected'}
      </StatusPill>{' '}
      <span className="station-identity__reach">
        The Station you are using now. Reached {reachPhrase(activeConnection)}.
      </span>{' '}
      {canRename && !renaming ? (
        <Button variant="link" onClick={onRename}>
          Rename
        </Button>
      ) : null}
    </span>
  );
}
