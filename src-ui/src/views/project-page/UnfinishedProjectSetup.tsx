import { type ApiRequestScope, useProjectQuery } from '@kontourai/station-sdk';
import { prepareProjectIdentity } from '@kontourai/station-sdk/project-identity';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { StationPath } from '../../components/StationPath';
import { ErrorState, SkeletonList } from '../../components/state';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../../components/state/AttachedNotice';
import { projectSetupObstacle } from '../../lib/project-setup';
import { describeStationFailure } from '../../utils/stationFailure';
import { openProjectSettings } from './project-room-navigation';
import './UnfinishedProjectSetup.css';

/**
 * A Project whose creation was cut off and that Station could not finish by
 * itself. Opening it tries once more, unasked; if that can't work either, it
 * says what is in the way and leaves the next try to the person.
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
  const folder = useProjectQuery(slug, {
    requestScope: scope,
    requireRequestScope: true,
  }).data?.workingDirectory;
  const [attempt, setAttempt] = useState(0);
  const finish = useMutation({
    mutationFn: () =>
      prepareProjectIdentity(scope.apiBase, slug, { requestScope: scope }),
    onSuccess: onFinished,
  });
  const { mutate } = finish;
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    mutate();
  }, [mutate]);
  const notice = (): AttachedNoticeMessage | null => {
    if (!finish.error) return null;
    const setup = projectSetupObstacle(finish.error);
    // Only a person's own try answers with whatever else went wrong.
    if (!setup && !attempt) return null;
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
        attempt: attempt || undefined,
      };
    const inSettings =
      setup.obstacle === 'folder_missing' ||
      setup.obstacle === 'source_repository_missing';
    return {
      tone: 'warning',
      text: setup.text,
      detail: folder && <StationPath path={folder} />,
      action: inSettings
        ? {
            label: 'Open settings',
            onClick: () => openProjectSettings(slug),
          }
        : undefined,
      attempt: attempt || undefined,
    };
  };
  if (!attempt && !finish.isError)
    return <SkeletonList count={2} label="Finishing this Project’s setup" />;
  return (
    <div className="unfinished-setup">
      <ErrorState
        variant="compact"
        title="This Project’s setup isn’t finished, so its channels are closed."
        description="Check that its folder is there, then finish it."
        action={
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
        }
      />
      <AttachedNotice
        place="over"
        className="unfinished-setup__notice"
        notice={notice()}
      />
    </div>
  );
}
