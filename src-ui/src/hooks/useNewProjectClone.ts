import type { RepositoryAcquisitionRequest } from '@kontourai/station-contracts/project';
import { useCallback, useEffect, useState } from 'react';
import {
  looksLikeGitUrl,
  normalizeWorkingDirectory,
  repositoryNameFromUrl,
} from '../components/modals/project-form-utils';
import type { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../utils/errorText';
import type { useNewProjectModalState } from './useNewProjectModalState';
import { useRepositoryAcquisition } from './useRepositoryAcquisition';

type HostScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;

/** Why a clone did not give the project a folder, in the person's words. */
interface CloneFailure {
  /** What the clone was of: the repository's name. */
  name: string;
  reason: string;
  /** What Details shows, for a person reporting the problem. */
  details: string[];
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
  stationName,
  createProject,
}: {
  state: NewProjectModalState;
  scope: HostScope;
  stationName: string;
  /** Makes the project once its folder is ready. */
  createProject: () => void;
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
  });
  const { clear, record } = acquisition;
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

  const failure: CloneFailure | null = (() => {
    if (!active) return null;
    const name =
      repositoryNameFromUrl(draft.cloneUrl) ||
      repositoryNameFromUrl(acquisition.failedRecord?.request.sourceUrl ?? '');
    const failedRecord = acquisition.failedRecord;
    if (failedRecord) {
      const hasRef = Boolean(failedRecord.request.sourceRef);
      return {
        name,
        reason: `The server says this repository doesn't exist, or ${stationName}'s Git sign-in can't see it. Check the address${hasRef ? ', the branch or tag' : ''}, or sign in to that host on ${stationName}.`,
        details: [
          `Operation ${failedRecord.request.requestId}`,
          failedRecord.error ?? '',
        ].filter(Boolean),
      };
    }
    if (acquisition.sourceFailure)
      return { name, reason: acquisition.sourceFailure, details: [] };
    if (acquisition.acquire.isError && acquisition.requestId)
      return {
        name,
        reason: userFacingErrorMessage(acquisition.acquire.error),
        details: [`Operation ${acquisition.requestId}`],
      };
    return null;
  })();

  // A finished clone continues the attempt Create started.
  useEffect(() => {
    if (!creating || !adopted) return;
    setCreatingId('');
    createProject();
  }, [adopted, creating, createProject]);

  const cloning =
    active &&
    (acquisition.acquire.isPending ||
      record?.phase === 'acquiring' ||
      (creating && !failure));

  /** Create, for a clone: starts it, or goes on to the project if it is done. */
  function create() {
    if (adopted) {
      createProject();
      return;
    }
    if (!looksLikeGitUrl(draft.cloneUrl)) {
      setMalformed(true);
      return;
    }
    setMalformed(false);
    if (acquisition.requestId && acquisition.acquire.isError) {
      setCreatingId(acquisition.requestId);
      acquisition.retry();
    } else {
      setCreatingId(
        acquisition.begin({
          sourceUrl: draft.cloneUrl,
          sourceRef: draft.cloneRef,
          subdirectory: draft.cloneSubdirectory,
        }),
      );
    }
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
    setCreatingId('');
    clear();
    if (draft.repositoryAcquisition) {
      setRepositoryAcquisition(null);
      setDirectory('');
    }
  }

  return {
    acquisition,
    changeSource,
    cloning,
    create,
    failure,
    malformed,
    /** True once a clone has produced the folder the project will use. */
    ready: adopted,
  };
}
