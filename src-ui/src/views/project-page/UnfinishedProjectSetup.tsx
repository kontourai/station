import type { ApiRequestScope } from '@kontourai/station-sdk';
import { prepareProjectIdentity } from '@kontourai/station-sdk/project-identity';
import { useMutation } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';
import { describeStationFailure } from '../../utils/stationFailure';

/**
 * A Project whose creation was cut off and that Station could not finish by
 * itself. Only a person can tell that its folder is right as it is now.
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
  const finish = useMutation({
    mutationFn: () =>
      prepareProjectIdentity(scope.apiBase, slug, { requestScope: scope }),
    onSuccess: onFinished,
  });
  return (
    <ErrorState
      variant="compact"
      title="This Project’s setup isn’t finished, so its channels are closed."
      description={
        finish.error
          ? describeStationFailure(finish.error).body
          : 'Check that its folder is there, then finish it.'
      }
      action={
        <Button
          pending={finish.isPending}
          pendingLabel="Finishing…"
          onClick={() => finish.mutate()}
        >
          Finish setup
        </Button>
      }
    />
  );
}
