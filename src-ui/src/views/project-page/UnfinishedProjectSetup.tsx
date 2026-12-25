import type { ApiRequestScope } from '@kontourai/station-sdk';
import { prepareProjectIdentity } from '@kontourai/station-sdk/project-identity';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { StationPath } from '../../components/StationPath';
import { ErrorState } from '../../components/state';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../../components/state/AttachedNotice';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useScopedProjectQuery } from '../../contexts/ProjectsContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { projectSetupObstacle } from '../../lib/project-setup';
import { describeStationFailure } from '../../utils/stationFailure';
import './UnfinishedProjectSetup.css';

/**
 * A Project whose creation was cut off and that Station could not finish by
 * itself. It tries again here, and says what is in the way if it still can't.
 */
export function UnfinishedProjectSetup({
  scope,
  slug,
  onFinished,
}: {
  scope: ApiRequestScope;
  slug: string;
  onFinished(): void;
}) {
  const { navigate } = useNavigationActions();
  const stationName = useActiveStationName() ?? undefined;
  const folder = useScopedProjectQuery(slug).data?.workingDirectory;
  const [attempt, setAttempt] = useState(0);
  const finish = useMutation({
    mutationFn: () =>
      prepareProjectIdentity(scope.apiBase, slug, { requestScope: scope }),
    onSuccess: onFinished,
  });
  const notice = (): AttachedNoticeMessage | null => {
    if (!finish.error) return null;
    const setup = projectSetupObstacle(finish.error);
    if (!setup)
      return {
        tone: 'warning',
        text: describeStationFailure(
          finish.error,
          undefined,
          undefined,
          undefined,
          { kind: 'write', refusal: 'finish the setup' },
        ).body,
        attempt,
      };
    const inSettings =
      setup.obstacle === 'folder_missing' ||
      setup.obstacle === 'source_repository_missing';
    return {
      tone: 'warning',
      text: setup.text,
      detail: folder && <StationPath path={folder} stationName={stationName} />,
      action: inSettings
        ? {
            label: 'Open settings',
            onClick: () =>
              navigate(`/projects/${encodeURIComponent(slug)}/settings`),
          }
        : undefined,
      attempt,
    };
  };
  return (
    <ErrorState
      variant="compact"
      title="This Project’s setup isn’t finished, so its channels are closed."
      description="Check that its folder is there, then finish it."
      action={
        <div className="unfinished-setup__finish">
          <Button
            pending={finish.isPending}
            pendingLabel="Finishing…"
            onClick={() => {
              setAttempt((count) => count + 1);
              finish.mutate();
            }}
          >
            Finish setup
          </Button>
          <AttachedNotice
            place="over"
            className="unfinished-setup__notice"
            notice={notice()}
          />
        </div>
      }
    />
  );
}
