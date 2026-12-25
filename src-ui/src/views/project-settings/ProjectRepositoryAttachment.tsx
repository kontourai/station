import type { ProjectIdentityView } from '@kontourai/station-contracts/project-identity';
import {
  mutateJson,
  readEnvelopeOrThrow,
  useProjectIdentityQuery,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  isProjectIdentityNotPrepared,
  prepareProjectIdentity,
} from '@kontourai/station-sdk/project-identity';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { NewProjectRepositorySource } from '../../components/modals/NewProjectRepositorySource';
import { StationPath } from '../../components/StationPath';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { errorText } from '../../utils/errorText';
import { projectIdentityReadRetry } from './ProjectRepositorySources';

/** How long after Git did not answer Station asks it again. */
const PREPARE_AGAIN_MS = 5_000;

/** Only a person can settle a 4xx; anything else passes by itself. */
const passes = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status >= 500;
};

/** What Station can name about a folder that gives no identity. */
const PREPARE_REASONS = new Map([
  ['project_folder_unreadable', "Git didn't answer for this Project's folder."],
  [
    'project_origin_missing',
    "This Project's folder has several Git remotes and none is named origin. Name one of them origin, then try again.",
  ],
]);
const prepareReason = (error: Error) =>
  PREPARE_REASONS.get((error as { code?: string }).code ?? '') ??
  errorText(error);

/**
 * A Project whose folder could not be read while it was created has no
 * identity, and a repository needs one. Station makes it as soon as this form
 * is there, and keeps trying while the cause can pass.
 */
function usePreparedProject(
  slug: string,
  projectId: string,
  authority: ApiRequestScope,
  missing: boolean,
) {
  const client = useQueryClient();
  // Kept while Station asks again, or the reason would come and go.
  const [failure, setFailure] = useState<Error | null>(null);
  const prepare = useMutation({
    retry: false,
    mutationFn: async () => {
      const made = await prepareProjectIdentity(authority.apiBase, slug, {
        requestScope: authority,
      });
      if (made.association.localProjectId !== projectId)
        throw new Error('This Project changed. Open it again.');
    },
    onError: setFailure,
    onSuccess: () => {
      setFailure(null);
      return client.invalidateQueries({ queryKey: ['projects', slug] });
    },
  });
  const { mutate, isIdle, error } = prepare;
  useEffect(() => {
    if (!missing) return;
    if (isIdle) return mutate();
    if (!error || !passes(error)) return;
    const again = setTimeout(() => mutate(), PREPARE_AGAIN_MS);
    return () => clearTimeout(again);
  }, [error, isIdle, missing, mutate]);
  return { failure, again: mutate };
}

export function ProjectRepositoryAttachment({
  slug,
  projectId,
  authority,
  stationName = 'the connected Station',
}: {
  slug: string;
  projectId: string;
  authority: ApiRequestScope;
  stationName?: string;
}) {
  const identity = useProjectIdentityQuery(slug, {
    requestScope: authority,
    expectedProjectId: projectId,
    retry: projectIdentityReadRetry,
  });
  const missing =
    identity.isError && isProjectIdentityNotPrepared(identity.error);
  const prepare = usePreparedProject(slug, projectId, authority, missing);
  const client = useQueryClient();
  const [selection, setSelection] = useState<{
    acquisitionId: string;
    path: string;
    expected: ProjectIdentityView;
  } | null>(null);
  const [useForCode, setUseForCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const checkboxId = useId();
  const attach = useMutation({
    retry: false,
    mutationFn: async (intent: {
      expectedIdentity: ProjectIdentityView['identity'];
      expectedLocalProjectId: string;
      acquisitionId: string;
      useForCode: boolean;
    }) => {
      const response = await mutateJson(
        `${authority.apiBase}/api/projects/${encodeURIComponent(slug)}/identity/repositories`,
        'POST',
        { requestScope: authority },
        intent,
      );
      const result = await readEnvelopeOrThrow<ProjectIdentityView>(response);
      if (!result) throw new Error('Repository attachment was not returned.');
      return result;
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['projects', slug] });
      setSelection(null);
    },
  });
  return (
    <section
      className="project-sources__form"
      aria-label="Add repository source"
    >
      {missing && prepare.failure ? (
        <ErrorState
          variant="compact"
          title="Couldn't get this Project ready for a repository"
          description={`${prepareReason(prepare.failure)}${passes(prepare.failure) ? ' Station keeps trying.' : ''}`}
          action={
            passes(prepare.failure) ? undefined : (
              <Button onClick={() => prepare.again()}>Try again</Button>
            )
          }
        />
      ) : identity.isError && !missing ? (
        <ErrorState
          variant="compact"
          title="Couldn't load this Project's repositories"
          description={errorText(identity.error)}
          action={
            <Button onClick={() => void identity.refetch()}>Try again</Button>
          }
        />
      ) : missing || identity.isPending ? (
        <SkeletonBlock count={1} label="Getting this Project ready" />
      ) : (
        <NewProjectRepositorySource
          expanded
          remoteOnly
          onBusyChange={setBusy}
          onUseCheckout={(path, _name, acquisitionId) => {
            if (!identity.data || attach.isPending) return;
            attach.reset();
            setSelection({ path, acquisitionId, expected: identity.data });
          }}
        />
      )}
      {selection && (
        <>
          <p>
            Chosen copy:{' '}
            <StationPath path={selection.path} stationName={stationName} />
          </p>
          <label className="project-sources__consent" htmlFor={checkboxId}>
            <input
              id={checkboxId}
              type="checkbox"
              checked={useForCode}
              disabled={attach.isPending || attach.isError}
              onChange={(event) => setUseForCode(event.target.checked)}
            />{' '}
            Use this repository for code work in this Project
          </label>
          {!selection.expected.identity.repos.length && (
            <p>
              This Project has no existing resource. Choose code work explicitly
              to attach its first repository.
            </p>
          )}
          <p>
            Choosing it for code work changes where new Agent sessions start.
            Other sources stay attached.
          </p>
          <Button
            type="button"
            disabled={
              busy ||
              attach.isPending ||
              identity.isFetching ||
              (!selection.expected.identity.repos.length && !useForCode)
            }
            onClick={() =>
              attach.mutate(
                attach.isError && attach.variables
                  ? attach.variables
                  : {
                      expectedIdentity: selection.expected.identity,
                      expectedLocalProjectId:
                        selection.expected.association.localProjectId,
                      acquisitionId: selection.acquisitionId,
                      useForCode,
                    },
              )
            }
          >
            {attach.isPending
              ? 'Attaching…'
              : attach.isError
                ? 'Retry saved attachment'
                : 'Attach repository'}
          </Button>
        </>
      )}
      {attach.isError && (
        <p role="alert">
          {errorText(attach.error)} Check Sources before retrying; a binding may
          already have been recorded. Existing files are preserved.
        </p>
      )}
      {attach.isSuccess && (
        <p role="status">
          Repository attached. Sources reflects its current state.
        </p>
      )}
    </section>
  );
}
