import { CoreUpdateLaunchCheck } from './CoreUpdateLaunchCheck';
import { StationRouteLearning } from './connections/useStationRoutes';
import { ServerOlderLaunchCheck } from './ServerOlderLaunchCheck';

export default function StationLaunchChecks({ apiBase }: { apiBase: string }) {
  return (
    <>
      <CoreUpdateLaunchCheck apiBase={apiBase} />
      <ServerOlderLaunchCheck />
      <StationRouteLearning />
    </>
  );
}
