import type { EnvironmentRef } from '@kontourai/station-contracts/execution-target';
import type { ProjectStartIntent } from '@kontourai/station-contracts/project';
import {
  applyProjectLayout,
  StationHttpError,
  useCreateProjectMutation,
  useFileSystemBrowseQuery,
} from '@kontourai/station-sdk';
import { type FormEvent, useEffect } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useToast } from '../contexts/ToastContext';
import {
  bindProjectContinuation,
  PROJECT_CONTINUATION_PARAM,
  readProjectContinuationDraft,
} from '../lib/continue-in-project';
import { userFacingErrorMessage } from '../utils/errorText';
import { describeStationFailure } from '../utils/stationFailure';
import { useIsMobile } from './useIsMobile';
import { useProjectCreationRecovery } from './useProjectCreationRecovery';
import { useProjectDraftState } from './useProjectDraftState';

interface ProjectDraft {
  name: string;
  slug: string;
  icon?: string;
  description?: string;
  workingDirectory?: string;
  repositoryAcquisitionId?: string;
  defaultEnvironment?: EnvironmentRef;
}

/**
 * A directory this submission checked, with the outcome's strength.
 *
 * `verdict: true` — the server ANSWERED about this path (a 4xx from the
 * browse route's `pathAccessFailure`: not found, not permitted, not a
 * folder). A fact about the draft: Create disables until the path is edited.
 *
 * `verdict: false` — the check FAILED TO HAPPEN (network refusal, 5xx, an
 * answer with neither data nor error). Nothing was established about the
 * path, so it must not disable Create: the message says "Try again", and a
 * disabled Create made that sentence a lie — the exact click-eating the
 * #765 audit hit twice on a loaded host (clicks silently dead against a
 * refusal the user never saw the reason for, then a later attempt working).
 * The POST is still withheld on this submission; the NEXT click re-checks.
 */
interface RejectedDirectory {
  path: string;
  message: string;
  verdict: boolean;
}

/**
 * A name a REFRESHED project list said is taken, and the free name to offer in
 * its place. Names only: the slug the name derives is not the person's to see.
 */
export interface ProjectNameConflict {
  suggestedName: string;
}

interface RejectedSlug {
  slug: string;
  conflict: ProjectNameConflict;
}

interface CreatedProject {
  id: string;
  continuationId?: string;
  startIntent?: ProjectStartIntent;
  recoveryKey?: string;
  slug: string;
  layoutId: string | null;
  layoutSlug?: string;
  creationRequestId?: string;
}

interface UseNewProjectSubmitOptions {
  startIntent?: ProjectStartIntent;
  apiBase: string;
  isOpen: boolean;
  continuationId?: string | null;
  /** The slug the draft currently derives; a refusal older than it is stale. */
  derivedSlug: string;
  normalizedDirectory: string;
  /**
   * Re-reads the project list from the SERVER and returns the name conflict if
   * the slug is still taken, or `null` to proceed. Anything it cannot
   * establish must be `null`: the POST is the authority
   */
  verifySlugAvailability?: (candidate: {
    name: string;
    slug: string;
  }) => Promise<ProjectNameConflict | null>;
  onComplete: (
    slug: string,
    layoutSlug?: string,
    startIntent?: ProjectStartIntent,
  ) => void | Promise<void>;
}

function wasCreating(creating: boolean, error: unknown): boolean {
  return creating && error instanceof StationHttpError && error.status === 409;
}

/**
 * The server's typed refusal for a taken name: its 409 carries the contract's
 * one sentence for this draft's name. Any other 409 (a retained operation that
 * conflicts, a lost storage race) is not a statement about the name.
 */
function isTakenNameRefusal(error: unknown): boolean {
  // The creation route answers a taken name with the slug it found taken as
  // data. The words of the refusal are never read.
  const data =
    error instanceof StationHttpError && error.status === 409
      ? (error.data as { takenSlug?: unknown } | undefined)
      : undefined;
  return typeof data?.takenSlug === 'string' && data.takenSlug.length > 0;
}

/**
 * Creates once, then retains the returned identity until its optional starter
 * layout is applied. A retry never repeats the creation POST.
 */
export function useNewProjectSubmit({
  apiBase,
  isOpen,
  continuationId,
  derivedSlug,
  normalizedDirectory,
  startIntent = 'workspace',
  verifySlugAvailability,
  onComplete,
}: UseNewProjectSubmitOptions) {
  const phone = useIsMobile();
  const toast = useToast(true);
  const authority = useHostRequestAuthorityScope();
  const recoveryKey =
    authority &&
    JSON.stringify([
      authority.apiBase,
      authority.draftRecoveryKey ?? authority.authorityKey,
    ]);
  const livePartition =
    authority && JSON.stringify([authority.apiBase, authority.authorityKey]);
  const createProjectMutation = useCreateProjectMutation(authority);
  const { refetch: validateDirectory } = useFileSystemBrowseQuery(
    normalizedDirectory || undefined,
    { enabled: false },
  );
  const [createdProject, setCreatedProject] =
    useProjectDraftState<CreatedProject | null>(null, recoveryKey);
  const [applyingStarter, setApplyingStarter] = useProjectDraftState(
    false,
    livePartition,
  );
  const [checkingDirectory, setCheckingDirectory] = useProjectDraftState(
    false,
    livePartition,
  );
  const [finishing, setFinishing] = useProjectDraftState(false, livePartition);
  const [checkingSlug, setCheckingSlug] = useProjectDraftState(
    false,
    livePartition,
  );
  const [error, setError] = useProjectDraftState<string | null>(
    null,
    livePartition,
  );
  const [rejectedDirectory, setRejectedDirectory] =
    useProjectDraftState<RejectedDirectory | null>(null, livePartition);
  const [rejectedSlug, setRejectedSlug] =
    useProjectDraftState<RejectedSlug | null>(null, livePartition);
  const recovery = useProjectCreationRecovery(
    isOpen,
    createProjectMutation.isPending || applyingStarter || finishing,
  );
  const outcome = recovery.outcome;
  const recoveredProject: CreatedProject | null =
    outcome?.phase === 'created' && outcome.project && recovery.pending
      ? {
          id: outcome.project.id,
          slug: outcome.project.slug,
          continuationId: recovery.pending.continuationId,
          layoutId: recovery.pending.starterLayoutId,
          startIntent: recovery.pending.startIntent ?? 'workspace',
          ...(outcome.starter?.phase === 'applied'
            ? { layoutSlug: outcome.starter.layoutSlug }
            : {}),
          recoveryKey,
          creationRequestId: recovery.pending.requestId,
        }
      : null;
  const resumable = recoveredProject ?? createdProject;

  useEffect(() => {
    if (!isOpen) {
      setCreatedProject(null);
      setApplyingStarter(false);
      setCheckingDirectory(false);
      setCheckingSlug(false);
      setError(null);
      setRejectedDirectory(null);
      setRejectedSlug(null);
    }
  }, [
    isOpen,
    setCreatedProject,
    setApplyingStarter,
    setCheckingDirectory,
    setCheckingSlug,
    setError,
    setRejectedDirectory,
    setRejectedSlug,
  ]);

  /**
   * 4-HOME-008. Returns the message to show against the Working Directory
   * field, or `null` when the folder was confirmed to exist.
   *
   * Every branch answers with a sentence. The old code did
   * `if (result.error) throw result.error`, which left two silent exits — a
   * settled query with neither data nor an error, and an `error` that was not
   * an `Error` — and submitting a nonexistent folder produced no POST, no
   * message, and no field state at all.
   */
  async function checkDirectory(): Promise<{
    message: string;
    verdict: boolean;
  } | null> {
    const result = await validateDirectory();
    if (result.error) {
      // `requestFileSystemBrowse` stamps the HTTP status on a server-refused
      // browse; a transport failure carries none. Only a 4xx is the server's
      // verdict ABOUT THE PATH — a 5xx or status-less failure is a check
      // that did not happen (see `RejectedDirectory`).
      const status = (result.error as { status?: unknown }).status;
      return {
        message:
          status === 404
            ? 'Folder not found'
            : describeStationFailure(result.error).body,
        verdict: typeof status === 'number' && status >= 400 && status < 500,
      };
    }
    if (result.data !== undefined) return null;
    // Neither an answer nor a reason: say exactly that rather than claim the
    // folder is missing (or, as before, say nothing).
    return {
      message: 'Station could not check this folder. Try again.',
      verdict: false,
    };
  }

  async function submit(
    event: Pick<FormEvent, 'preventDefault'>,
    draft: ProjectDraft,
  ) {
    event.preventDefault();
    setError(null);
    // True only while the creation POST itself is in flight: a 409 from there
    // is a possible name collision, a 409 from a later step is not.
    let creating = false;
    // The saved request this attempt created, if the Station keeps one.
    let attemptedRequestId: string | undefined;
    try {
      if (createdProject && createdProject.recoveryKey !== recoveryKey)
        throw new Error(
          'Station access changed. Return to the Station account that created this Project to finish its starter.',
        );
      let project = resumable;
      const retained = recovery.pending;
      const selectedDraft = retained?.draft ?? draft;
      const formContinuationId =
        authority &&
        continuationId &&
        window.location.pathname === '/projects/new' &&
        new URLSearchParams(window.location.search).get(
          PROJECT_CONTINUATION_PARAM,
        ) === continuationId &&
        readProjectContinuationDraft(authority, continuationId)
          ? continuationId
          : undefined;
      if (!project) {
        if (!retained && normalizedDirectory) {
          setCheckingDirectory(true);
          const directoryProblem = await checkDirectory().finally(() =>
            setCheckingDirectory(false),
          );
          if (directoryProblem) {
            setRejectedDirectory({
              path: normalizedDirectory,
              ...directoryProblem,
            });
            return;
          }
          setRejectedDirectory(null);
        }

        if (!retained && verifySlugAvailability) {
          setCheckingSlug(true);
          const nameConflict = await verifySlugAvailability(draft).finally(() =>
            setCheckingSlug(false),
          );
          if (nameConflict) {
            setRejectedSlug({ slug: draft.slug, conflict: nameConflict });
            return;
          }
          setRejectedSlug(null);
        }

        if (authority && !authority.isCurrent())
          throw new Error(
            'Station access changed. Retry this Project on the selected Station.',
          );
        if (outcome?.phase === 'uncertain' || outcome?.phase === 'unavailable')
          throw new Error(
            'The saved Project creation is unresolved or unavailable. Inspect its result or set this setup aside before starting another.',
          );
        const pending = await recovery.prepare(
          selectedDraft,
          null,
          startIntent,
          formContinuationId,
        );
        attemptedRequestId = pending?.requestId;
        creating = true;
        const created = await createProjectMutation.mutateAsync(
          pending
            ? {
                ...pending.draft,
                creationRequestId: pending.requestId,
                starterLayoutId: pending.starterLayoutId,
              }
            : selectedDraft,
        );
        creating = false;
        // Retained with the created identity so a retry applies the SAME
        // starter this attempt chose, even if the picker moves underneath.
        project = {
          id: created.id,
          slug: created.slug,
          continuationId: pending ? pending.continuationId : formContinuationId,
          layoutId: pending ? pending.starterLayoutId : null,
          startIntent: pending?.startIntent ?? startIntent,
          recoveryKey,
          ...(pending ? { creationRequestId: pending.requestId } : {}),
        };
        setCreatedProject(project);
      }

      if (
        project.recoveryKey !== recoveryKey ||
        (authority && !authority.isCurrent())
      ) {
        throw new Error(
          'Station access changed. Return to the Station account that created this Project to finish its starter.',
        );
      }
      if (authority && project.continuationId && project.id)
        bindProjectContinuation(authority, project.continuationId, project.id);

      if (project.layoutId && !project.layoutSlug) {
        const layoutId = project.layoutId;
        setApplyingStarter(true);
        try {
          const layout = await applyProjectLayout(
            apiBase,
            project.slug,
            layoutId,
            {
              ...(authority ? { requestScope: authority } : {}),
              ...(project.creationRequestId
                ? {
                    creationRequestId: project.creationRequestId,
                    retryUncertain: Boolean(
                      outcome?.phase === 'created' &&
                        outcome.starter?.phase === 'uncertain',
                    ),
                  }
                : {}),
            },
          );
          project = { ...project, layoutSlug: layout.slug };
          setCreatedProject(project);
        } finally {
          setApplyingStarter(false);
        }
      }

      if (authority && !authority.isCurrent())
        throw new Error(
          'Station access changed after setup. Return to the Station account that created this Project.',
        );
      setFinishing(true);
      try {
        if (project.startIntent && project.startIntent !== 'workspace')
          await onComplete(
            project.slug,
            project.layoutSlug,
            project.startIntent,
          );
        else await onComplete(project.slug, project.layoutSlug);
        if (!phone) toast?.showToast('Project created', undefined, 6000);
        if (project.creationRequestId)
          recovery.clear(project.creationRequestId);
      } finally {
        setFinishing(false);
      }
    } catch (err: unknown) {
      // The creation POST is the authority on a taken name. When it refuses
      // with a 409, ask the server's list again and show the same Name taken
      // chip and suggestion the pre-check shows. A setup that was saved for
      // THIS attempt (no earlier one was retained) is settled first when the
      // refusal is the taken-name sentence and the fresh list agrees: nothing
      // was created, so the saved request must not keep the form disabled
      // under the suggestion. Ambiguous failures keep their saved setup.
      if (wasCreating(creating, err) && !recovery.pending) {
        const nameConflict =
          verifySlugAvailability && (await verifySlugAvailability(draft));
        if (nameConflict) {
          if (attemptedRequestId && isTakenNameRefusal(err)) {
            try {
              recovery.clear(attemptedRequestId);
            } catch (settleError) {
              setError(userFacingErrorMessage(settleError));
              return;
            }
          }
          setRejectedSlug({ slug: draft.slug, conflict: nameConflict });
          return;
        }
        // A refusal the list does not explain (a lost storage race). Without a
        // saved setup nothing can have been kept; with one, the saved request
        // is what answers whether it was created, so say no more than before.
        if (!attemptedRequestId) {
          setError('Not created.');
          return;
        }
      }
      setError(userFacingErrorMessage(err));
    }
  }

  return {
    hasCreatedProject: resumable !== null,
    canOpenCreatedProject: Boolean(
      resumable && (!resumable.layoutId || resumable.layoutSlug),
    ),
    hasRecoveryIntent: Boolean(recovery.pending) || recovery.corrupt,
    recovery,
    recoveryBusy: Boolean(recovery.pending && recovery.operation.isFetching),
    setAsideRecovery() {
      try {
        recovery.clear();
        setCreatedProject(null);
        setError(null);
      } catch (error) {
        setError(userFacingErrorMessage(error));
      }
    },
    error,
    /**
     * The folder this submission PROVED inaccessible (a server 4xx verdict),
     * and what to say about it. Read as a field error only while the typed
     * directory is still that same path — editing the field makes the
     * verdict stale, and a stale verdict must not keep Create disabled.
     */
    directoryError:
      rejectedDirectory?.verdict &&
      rejectedDirectory.path === normalizedDirectory
        ? rejectedDirectory.message
        : null,
    /**
     * A check that failed to HAPPEN for the still-current path. Rendered in
     * the same field slot, but it must never disable Create — "Try again."
     * with the retry control disabled is the #765 click-eater. Clicking
     * Create re-runs the check.
     */
    directoryNotice:
      rejectedDirectory &&
      !rejectedDirectory.verdict &&
      rejectedDirectory.path === normalizedDirectory
        ? rejectedDirectory.message
        : null,
    /**
     * A duplicate refusal that a REFRESHED project list actually supported,
     * scoped to the slug it was made about — editing the name makes it stale,
     * and a stale refusal must not keep Create disabled.
     */
    nameConflict:
      rejectedSlug && rejectedSlug.slug === derivedSlug
        ? rejectedSlug.conflict
        : null,
    submit,
    submitting:
      createProjectMutation.isPending ||
      applyingStarter ||
      checkingDirectory ||
      checkingSlug ||
      finishing,
  };
}
