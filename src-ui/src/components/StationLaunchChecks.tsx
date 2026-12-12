import { readClientReleaseVersion } from '../build-info';
import { useDeveloperFeatures } from '../hooks/useDeveloperFeatures';
import { CoreUpdateLaunchCheck } from './CoreUpdateLaunchCheck';
import { StationRouteLearning } from './connections/useStationRoutes';
import { LazyBoundary } from './LazyBoundary';

const loadVersionCheck = () =>
  import('./ServerOlderLaunchCheck').then(({ ServerOlderLaunchCheck }) => ({
    default: ServerOlderLaunchCheck,
  }));

export default function StationLaunchChecks({ apiBase }: { apiBase: string }) {
  const { stationRoutes } = useDeveloperFeatures();
  // A browser served by this Station already uses its release. Keep
  // cross-version comparison out of that path and unstamped builds.
  const clientVersion =
    apiBase === window.location.origin ? null : readClientReleaseVersion();
  return (
    <>
      <CoreUpdateLaunchCheck apiBase={apiBase} />
      {clientVersion && (
        <LazyBoundary
          load={loadVersionCheck}
          pending={null}
          componentProps={{ clientVersion }}
        />
      )}
      {stationRoutes && <StationRouteLearning />}
    </>
  );
}
