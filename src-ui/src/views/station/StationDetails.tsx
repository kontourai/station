import { useConnections } from '@kontourai/station-connect';
import { useSystemStatusForApiBaseQuery } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { probeStation } from '../../lib/stationSwitcher';
import { relativeTimeAgo } from '../../utils/relativeTime';

/**
 * What the Station says about itself: where it is reached, which version and
 * build it runs, and whether it answered its last health check. One group for
 * the overview on a desktop and on a phone, so the header menu does not have
 * to carry a Details entry of its own.
 */
export function StationDetails() {
  const { activeConnection } = useConnections();
  const { apiBase } = useApiBase();
  const status = useSystemStatusForApiBaseQuery(apiBase);
  const address = activeConnection?.url ?? apiBase;
  const handshake = useQuery({
    queryKey: ['station-handshake-version', address],
    queryFn: () => probeStation(address),
    staleTime: 60_000,
    retry: false,
  });
  const version = handshake.data?.serverVersion;
  const build = status.data?.build;
  return (
    <PageGroup label="Details">
      <PageGroupList>
        <PageRow label="Address" description={<code>{address}</code>} />
        {version ? <PageRow label="Version" description={version} /> : null}
        {build?.shortSha ? (
          <PageRow
            label="Build"
            description={[build.shortSha, build.channel]
              .filter(Boolean)
              .join(' · ')}
          />
        ) : null}
        {status.isError || status.dataUpdatedAt ? (
          <PageRow
            label="Health"
            description={
              status.isError ? (
                <span className="station-details__bad">Can’t reach it</span>
              ) : (
                `Checked ${relativeTimeAgo(status.dataUpdatedAt, Date.now())}`
              )
            }
          />
        ) : null}
      </PageGroupList>
    </PageGroup>
  );
}
