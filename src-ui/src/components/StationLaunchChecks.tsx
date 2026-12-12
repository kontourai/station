import { useDeveloperFeatures } from '../hooks/useDeveloperFeatures';
import { CoreUpdateLaunchCheck } from './CoreUpdateLaunchCheck';
import { StationRouteLearning } from './connections/useStationRoutes';
import { ServerOlderLaunchCheck } from './ServerOlderLaunchCheck';

export default function StationLaunchChecks({ apiBase }: { apiBase: string }) {
  const { stationRoutes } = useDeveloperFeatures();
  return (
    <>
      <CoreUpdateLaunchCheck apiBase={apiBase} />
      <ServerOlderLaunchCheck />
      {stationRoutes && <StationRouteLearning />}
    </>
  );
}
