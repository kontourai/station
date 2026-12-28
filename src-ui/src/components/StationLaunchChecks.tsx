import { ContextMenuKey } from './ContextMenuKey';
import { CoreUpdateLaunchCheck } from './CoreUpdateLaunchCheck';
import { StationRouteLearning } from './connections/useStationRoutes';
import { ReloadQuestion } from './ReloadQuestion';
import { ServerOlderLaunchCheck } from './ServerOlderLaunchCheck';

export default function StationLaunchChecks({ apiBase }: { apiBase: string }) {
  return (
    <>
      <CoreUpdateLaunchCheck apiBase={apiBase} />
      <ServerOlderLaunchCheck />
      <StationRouteLearning />
      <ReloadQuestion />
      {/* Not a check: it is here because it need not load before first view. */}
      <ContextMenuKey />
    </>
  );
}
