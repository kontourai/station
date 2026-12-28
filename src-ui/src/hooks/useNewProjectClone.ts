import type {
  RepositoryAcquisition,
  RepositoryAcquisitionRequest,
} from '@kontourai/station-contracts/project';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  looksLikeGitUrl,
  normalizeWorkingDirectory,
} from '../components/modals/project-form-utils';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../utils/errorText';
import { useGitMissing } from './useGitMissing';
import type { useNewProjectModalState } from './useNewProjectModalState';
import { useRepositoryAcquisition } from './useRepositoryAcquisition';

type HostScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;

/**
 * Why a clone did not give the project a folder, in the person's words. The
 * server's record does not say why a clone failed, so the form does not
 * guess: it says it could not clone, and Details carries the record.
 */
interface CloneFailure {
  /** The one sentence about what happened. */
  title: string;
  /** The server's own sentence, when it gave one worth reading. */
  reason?: string;
  /** What Details shows, for a person reporting the problem. */
  details: string[];
  /**
   * Whether the Station confirmed nothing was made. A refusal, a recorded
   * failure and an operation it has no record of are confirmed; a request
   * that went unanswered is not.
   */
  nothingCreated: boolean;
  /** Try again starts a new clone rather than asking after the old one. */
  startFresh: boolean;
  /** Whether the address may be what went wrong. */
  address: boolean;
  /** Git has no sign-in for GitHub, and this repository needs one. */
  gitHubSignIn?: boolean;
}

const COULDNT_CLONE = "Station couldn't clone this repository.";

function deriveCloneSetupSteps(
  record: RepositoryAcquisition | undefined,
  cloning: boolean,
  interrupted: boolean,
  recovering: boolean,
  creatingProject: boolean,
) {
  const startedAt = record?.updatedAt;
  if (creatingProject || record?.phase === 'ready')
    return {
      step: 'create',
      state: creatingProject || !recovering ? 'running' : 'waiting',
    } as const;
  if (record?.phase === 'acquiring')
    return {
      step: 'clone',
      state: 'running',
      detail: recovering
        ? 'This window closed before the clone finished.'
        : undefined,
      startedAt,
    } as const;
  if (cloning) return { step: 'check', state: 'running' } as const;
  if (interrupted)
    return {
      step: 'clone',
      state: 'failed',
      detail: 'Stopped when Station restarted.',
    } as const;
  return {
    step: 'clone',
    state: 'failed',
    detail:
      record?.phase === 'failed' ? record.error || COULDNT_CLONE : undefined,
  } as const;
}

/**
 * The clone behind New Project's "Clone from Git": one Create that clones the
 * repository, then makes the project in the folder it produced. A malformed
 * URL is caught before any request; a refusal or a failed clone stays on the
 * form beside the URL with a reason, and creates nothing.
 */
export function useNewProjectClone({
  state,
  scope,
  createProject,
}: {
  state: NewProjectModalState;
  scope: HostScope;
  /** Makes the project once its folder is ready. */
  createProject: () => Promise<boolean | undefined> | undefined;
}) {
  const { draft } = state;
  const { setCloneRef, setCloneSubdirectory, setCloneUrl } = draft;
  const { setDirectory, setRepositoryAcquisition } = draft;
  const active = draft.source === 'clone';
  const restoreSource = useCallback(
    (request: RepositoryAcquisitionRequest) => {
      setCloneUrl(request.sourceUrl);
      setCloneRef(request.sourceRef ?? '');
      setCloneSubdirectory(request.subdirectory ?? '');
    },
    [setCloneRef, setCloneSubdirectory, setCloneUrl],
  );
  const acquisition = useRepositoryAcquisition({
    scope,
    onRestoreSource: restoreSource,
    newProject: true,
  });
  const gitMissing = useGitMissing(scope.apiBase, active);
  const { clear, record, restored, cancel: cancelMutation } = acquisition;
  const [stopRequested, setStopRequested] = useState(false);
  const [notice, setNotice] = useState('');
  const restoredRequest = useRef('');
  const restoreId = restored.setup?.requestId;
  const {
    setName,
    setNameTouched,
    setDescription,
    setIcon,
    setIconDisabled,
    setDefaultEnvironment,
    setCopyEngineChats,
    setSource,
    setStartIntent,
  } = draft;

  useEffect(() => {
    const setup = restored.setup;
    if (
      !setup ||
      restoredRequest.current === setup.requestId ||
      state.submission.hasRecoveryIntent
    )
      return;
    restoredRequest.current = setup.requestId;
    setName(setup.name);
    setNameTouched(true);
    setDescription(setup.description);
    setIcon(setup.icon);
    setIconDisabled(setup.iconDisabled);
    setDefaultEnvironment(setup.defaultEnvironment);
    setCopyEngineChats(setup.copyEngineChats !== false);
    setSource('clone');
    setStartIntent('workspace');
  }, [
    restored.setup,
    setName,
    setNameTouched,
    setDescription,
    setIcon,
    setIconDisabled,
    setDefaultEnvironment,
    setCopyEngineChats,
    setSource,
    setStartIntent,
    state.submission.hasRecoveryIntent,
  ]);

  useEffect(() => {
    if (record && (!draft.cloneUrl || restoreId === record.request.requestId))
      restoreSource(record.request);
  }, [record, draft.cloneUrl, restoreId, restoreSource]);
  const [malformed, setMalformed] = useState(false);
  // The clone Create started. It is the attempt only while that operation is
  // the retained one: a failure or a change of source forgets the operation,
  // which ends the attempt without anything having to say so.
  const [creatingId, setCreatingId] = useState('');
  const creating = creatingId !== '' && creatingId === acquisition.requestId;
  const recoveryKey = JSON.stringify([
    scope.apiBase,
    scope.draftRecoveryKey ?? scope.authorityKey,
  ]);

  const ready = active && record?.phase === 'ready' ? record : undefined;
  const checkout = ready
    ? normalizeWorkingDirectory(ready.workingDirectory ?? ready.checkoutPath)
    : undefined;
  const sameSource =
    ready !== undefined &&
    ready.request.sourceUrl === draft.cloneUrl.trim() &&
    (ready.request.sourceRef ?? '') === draft.cloneRef.trim() &&
    (ready.request.subdirectory ?? '') === draft.cloneSubdirectory.trim();
  const adopted =
    ready !== undefined &&
    draft.repositoryAcquisition?.id === ready.request.requestId &&
    draft.repositoryAcquisition.directory === checkout;

  // A finished clone is the project's folder. After a reload the retained
  // operation is the only trace of what was cloned, so an empty form takes
  // its source back; a form holding another source drops the stale clone.
  useEffect(() => {
    if (!ready || !checkout || adopted) return;
    if (!sameSource) {
      if (draft.cloneUrl.trim()) {
        clear();
        return;
      }
      restoreSource(ready.request);
    }
    setRepositoryAcquisition({
      id: ready.request.requestId,
      directory: checkout,
      recoveryKey,
    });
    setDirectory(checkout);
  }, [
    adopted,
    checkout,
    clear,
    draft.cloneUrl,
    ready,
    recoveryKey,
    restoreSource,
    sameSource,
    setDirectory,
    setRepositoryAcquisition,
  ]);

  // The Station has no record of an operation it was asked about: a 404 on
  // the operation itself is its own confirmation that nothing was started.
  const operationStatus = (acquisition.operation.error as { status?: unknown })
    ?.status;
  const operationAbsent = operationStatus === 404;
  const failure: CloneFailure | null = (() => {
    if (!active) return null;
    const failedRecord =
      acquisition.failedRecord ??
      (record?.phase === 'failed' ? record : undefined);
    if (failedRecord && !failedRecord.interrupted)
      return {
        title: COULDNT_CLONE,
        ...(failedRecord.cause === 'git-missing'
          ? { reason: "Git isn't installed on the Station computer." }
          : {}),
        address: failedRecord.cause === undefined,
        gitHubSignIn: failedRecord.cause === 'github-sign-in',
        details: [
          `Operation ${failedRecord.request.requestId}`,
          failedRecord.error ?? '',
        ].filter(Boolean),
        nothingCreated: true,
        startFresh: true,
      };
    if (acquisition.sourceFailure)
      return {
        title: COULDNT_CLONE,
        reason: acquisition.sourceFailure,
        address: true,
        details: [],
        nothingCreated: true,
        startFresh: true,
      };
    if (acquisition.acquire.isError && acquisition.requestId)
      return operationAbsent
        ? {
            title: COULDNT_CLONE,
            reason: 'Station has no record of this clone.',
            address: false,
            details: [`Operation ${acquisition.requestId}`],
            nothingCreated: true,
            startFresh: true,
          }
        : {
            title: "Station couldn't confirm the clone started.",
            reason: userFacingErrorMessage(acquisition.acquire.error),
            address: false,
            details: [`Operation ${acquisition.requestId}`],
            nothingCreated: false,
            startFresh: false,
          };
    return null;
  })();

  async function submitCheckout() {
    if (await createProject()) clear();
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: each admitted checkout starts at most one creation.
  useEffect(() => {
    if (
      !creating ||
      !adopted ||
      stopRequested ||
      state.submission.hasRecoveryIntent
    )
      return;
    setCreatingId('');
    void submitCheckout();
  }, [adopted, creating, stopRequested, state.submission.hasRecoveryIntent]);

  // Keep the pending intent through the admission read. An acquisition may
  // finish before the cancel reaches the host. Its checkout remains usable.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the guards consume each stop intent once.
  useEffect(() => {
    if (record?.phase === 'cancelled') {
      if (stopRequested && cancelMutation.isPending) return;
      setStopRequested(false);
      setCreatingId('');
      if (active) setNotice('Clone stopped. Nothing was created.');
      clear();
      return;
    }
    if (!stopRequested) return;
    if (record?.phase === 'ready' || cancelMutation.isError) {
      setStopRequested(false);
      setNotice(
        record?.phase === 'ready'
          ? 'The clone finished before it could be stopped. No project was created.'
          : "Station couldn't confirm the clone stopped.",
      );
      return;
    }
    if (record && cancelMutation.isIdle) {
      cancelMutation.mutate();
    } else if (!record && acquisition.acquire.isError) {
      setStopRequested(false);
      setNotice("Station couldn't confirm the clone stopped.");
    }
  }, [
    active,
    record,
    stopRequested,
    cancelMutation.status,
    acquisition.acquire.isError,
  ]);

  const cloning =
    active &&
    (acquisition.acquire.isPending ||
      stopRequested ||
      (creating &&
        !failure &&
        !record?.interrupted &&
        record?.phase !== 'cancelled'));
  const interrupted =
    active &&
    !acquisition.acquire.isPending &&
    record?.phase === 'failed' &&
    record.interrupted === true;
  const recovering =
    (Boolean(restored.setup) || Boolean(restored.corrupt)) &&
    !state.submission.hasRecoveryIntent;

  function cancel() {
    cancelMutation.reset();
    setCreatingId('');
    setStopRequested(true);
  }

  /** Create, for a clone: starts it, or goes on to the project if it is done. */
  function create() {
    setNotice('');
    if (adopted) {
      void submitCheckout();
      return;
    }
    if (
      interrupted ||
      (recovering && record?.phase === 'failed') ||
      (acquisition.requestId &&
        acquisition.acquire.isError &&
        failure &&
        !failure.startFresh)
    ) {
      setCreatingId(acquisition.requestId);
      acquisition.retry();
      return;
    }
    if (!looksLikeGitUrl(draft.cloneUrl)) {
      setMalformed(true);
      return;
    }
    setMalformed(false);
    if (acquisition.requestId) clear();
    setCreatingId(
      acquisition.begin(
        {
          sourceUrl: draft.cloneUrl,
          sourceRef: draft.cloneRef,
          subdirectory: draft.cloneSubdirectory,
          ...(state.parentDirectory
            ? {
                projectName: draft.resolvedName,
                parentDirectory: state.parentDirectory,
              }
            : {}),
        },
        {
          name: draft.resolvedName,
          description: draft.description,
          icon: draft.icon,
          iconDisabled: draft.iconDisabled,
          defaultEnvironment: draft.defaultEnvironment,
          copyEngineChats: draft.copyEngineChats,
        },
      ),
    );
  }

  /** An address that is there and is not a Git URL: said before any request. */
  const malformedUrl =
    draft.cloneUrl.trim() !== '' && !looksLikeGitUrl(draft.cloneUrl);

  /** Leaving the address field with a malformed one says so at once. */
  function checkUrl() {
    if (malformedUrl) setMalformed(true);
  }

  /** A change to the source ends any clone and failure that were about the old one. */
  function changeSource(next: {
    url?: string;
    ref?: string;
    subdirectory?: string;
  }) {
    if (next.url !== undefined) setCloneUrl(next.url);
    if (next.ref !== undefined) setCloneRef(next.ref);
    if (next.subdirectory !== undefined)
      setCloneSubdirectory(next.subdirectory);
    setMalformed(false);
    setNotice('');
    setCreatingId('');
    clear();
    if (draft.repositoryAcquisition) {
      setRepositoryAcquisition(null);
      setDirectory('');
    }
  }

  return {
    acquisition,
    cancel,
    changeSource,
    checkUrl,
    steps: (creatingProject: boolean) =>
      deriveCloneSetupSteps(
        record,
        cloning,
        interrupted,
        recovering,
        creatingProject,
      ),
    cloning,
    create,
    failure,
    /** No Git on the Station computer: said before a clone is tried. */
    gitMissing,
    interrupted,
    notice,
    recovering,
    stopRequested,
    malformed,
    malformedUrl,
    /** True once a clone has produced the folder the project will use. */
    ready: adopted,
  };
}
