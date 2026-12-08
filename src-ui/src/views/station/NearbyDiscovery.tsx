import type { LanDiscoveryStatus } from '@kontourai/station-contracts/config';
import {
  useConfigProvenanceQuery,
  useConfigQuery,
  useUpdateConfigMutation,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { SkeletonBlock } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  isManagedLock,
  ManagedSettingBadge,
} from '../settings/SettingRowStatus';

/**
 * "Let nearby devices find this Station": the Station's existing discovery
 * setting, on the page where its devices are. It makes the Station's name and
 * local address visible to devices on the same network; it grants nothing, and
 * connecting still needs approval. It is a different thing from "Find nearby"
 * on Stations you can open, which looks for other Stations from this browser.
 */
export function NearbyDiscovery({ stationName }: { stationName: string }) {
  const query = useConfigQuery({ refetchInterval: 2000 });
  const update = useUpdateConfigMutation();
  const status: LanDiscoveryStatus | undefined = query.data?.lanDiscoveryStatus;
  const enabled = query.data?.lanDiscoveryEnabled === true;
  // #4517: the managed policy may lock this setting.
  const managed = useConfigProvenanceQuery().data?.lanDiscoveryEnabled;
  const label = `Let nearby devices find ${stationName}`;
  return (
    <div className="station-nearby">
      <PageRow
        id="lan-discovery"
        className="page-row--control-inline"
        data-catalog-id="lan-discovery"
        title={label}
        description="Phones and laptops on the same Wi-Fi see it in their list of nearby Stations."
        status={<ManagedSettingBadge provenance={managed} />}
        control={
          <Toggle
            checked={enabled}
            showStateLabel
            label={label}
            disabled={
              query.isPending ||
              query.isError ||
              update.isPending ||
              isManagedLock(managed)
            }
            onChange={(next) => update.mutate({ lanDiscoveryEnabled: next })}
          />
        }
      />
      {query.isPending ? (
        <SkeletonBlock count={1} label="Reading discovery status" />
      ) : query.isError || (enabled && status?.state !== 'published') ? (
        // Said only when something is worth saying: it is On but not yet found
        // by neighbours, or it could not be read. Off, and found, say nothing.
        <p className="station-devices__note" role="status">
          {query.isError
            ? 'Discovery status could not be refreshed.'
            : (status?.message ?? 'Discovery status is unavailable.')}
        </p>
      ) : null}
      {update.isError ? (
        <p role="alert" className="station-devices__error">
          {describeStationFailure(update.error).body}
        </p>
      ) : null}
      {query.isError ? (
        <Button size="sm" onClick={() => void query.refetch()}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}
